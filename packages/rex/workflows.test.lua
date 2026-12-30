-- Check menu choices with test data.
local workflow = rex and rex.args and rex.args.workflow or arg[1]
local steps, calls = {}, {}
local local_endpoint = "unix:///fixture/rex.sock"
local fail_discovery = false
local client = { session_id = "fixture-session", block_id = "fixture-block" }
local function reply(data)
  return { ok = true, stdout = { ok = true, data = data } }
end
local function option(argv, prefix)
  for _, value in ipairs(argv) do
    if value:sub(1, #prefix) == prefix then
      return value:sub(#prefix + 1)
    end
  end
end
local function next_step(options, kind)
  local step = table.remove(steps, 1)
  assert(step and step.kind == kind and options.title == step.title, "Unexpected prompt: " .. options.title)
  if step.value ~= nil then
    assert(options.value == step.value, "Value was not preserved in " .. options.title)
  end
  return step
end
local function pick(title, choice, first)
  return { kind = "pick", title = title, choice = choice, first = first }
end
local function input(title, choice, value)
  return { kind = "input", title = title, choice = choice, value = value }
end
local mock = {
  call = function(method, _args)
    if method == "server.status" then
      return { host_id = "fixture", listeners = { { transport = "unix", endpoint = local_endpoint } } }
    elseif method == "session.describe_block" then
      return { block = { host_id = "fixture", creator_name = "com.superlogical.terminal" } }
    elseif method == "com.superlogical.terminal.process" then
      return { foreground = { cwd = "/work/current" } }
    end
    error("Unexpected Rex call: " .. method)
  end,
  json = {
    decode = function(value)
      return value
    end,
  },
  exec = setmetatable({}, {
    __call = function(_, argv, opts)
      assert(opts.env.REX_SERVER == local_endpoint)
      calls[#calls + 1] = { unpack(argv) }
      if argv[2] == "palette-context" then
        local checkout = option(argv, "--mount-git=")
        return reply({
          checkout = checkout ~= "/work/stale" and checkout or false,
          name = checkout == "/work/current" and "current-auto"
            or checkout == "/work/other" and "other-auto"
            or "sandbox-auto",
          programs = {
            { id = "shell", title = "Shell" },
            { id = "codex", title = "Codex" },
            { id = "claude", title = "Claude Code" },
            { id = "opencode", title = "OpenCode" },
          },
        })
      elseif argv[2] == "palette-checkouts" then
        if fail_discovery then
          fail_discovery = false
          return { timed_out = true }
        end
        return reply({
          root = option(argv, "--project-root=") or "/home",
          checkouts = {
            { path = "/work/other", title = "work/other" },
            { path = "/work/stale", title = "work/stale" },
          },
        })
      elseif argv[2] == "palette-sandboxes" then
        return reply({ sandboxes = { { name = "back", state = "running" }, { name = "stopped", state = "stopped" } } })
      elseif argv[2] == "run" or argv[2] == "start" or argv[2] == "stop" then
        return reply({ rex_session = "new-session" })
      end
      error("Unexpected launcher command: " .. argv[2])
    end,
  }),
  ui = {
    pick = function(options)
      local step = next_step(options, "pick")
      if step.first then
        assert(options.items[1].title == step.first, "Back must appear first")
      end
      if step.check then
        step.check(options.items)
      end
      if step.choice == nil then
        return nil, "cancelled"
      end
      for _, item in ipairs(options.items) do
        if item.id == step.choice then
          return step.choice
        end
      end
      error("Missing picker choice: " .. step.choice)
    end,
    input = function(options)
      local step = next_step(options, "input")
      if step.choice == nil then
        return nil, "cancelled"
      end
      return step.choice
    end,
  },
}

local controls = assert(loadfile(workflow))()("/fixture/agent-sandbox", {
  pick = mock.ui.pick,
  input = mock.ui.input,
  call = mock.call,
  exec = function(argv, env)
    local result = mock.exec(argv, { env = env })
    if result.timed_out then
      return nil, "timed out"
    end
    return result.stdout.data
  end,
})
local function invoke(verb, prompts)
  steps, calls = prompts, {}
  local result = controls[verb](client, { host_id = "fixture" }, { REX_SERVER = local_endpoint })
  assert(#steps == 0, "Unconsumed prompts")
  return result
end
local function mutations()
  local result = {}
  for _, argv in ipairs(calls) do
    if argv[2] == "run" or argv[2] == "start" or argv[2] == "stop" then
      result[#result + 1] = argv
    end
  end
  return result
end
local programs = "Launch Agent Sandbox: Program"
local codex = "Launch Codex"
local first = "Choose another checkout"
local back = "__back"
local root_back = "Back"
local function has_flag(argv, flag)
  for _, value in ipairs(argv) do
    if value == flag then
      return true
    end
  end
  return false
end
local function check(items, id, field, value)
  for _, item in ipairs(items) do
    if item.id == id then
      assert(item[field] == value, id .. " " .. field)
      return
    end
  end
  error("Missing item " .. id)
end
local function state_step(title, choice, verify)
  local step = pick(title, choice)
  step.check = verify
  return step
end
local function launch_args()
  assert(#mutations() == 1)
  return mutations()[1]
end
-- Back leaves the launch flow without creating a sandbox.
invoke("launch", { pick(programs, back, root_back) })
assert(#mutations() == 0)

-- Refresh keeps the search root, then Back returns to the launch options.
invoke("launch", {
  pick(programs, "shell", root_back),
  pick("Launch Shell", "checkout", "Back"),
  pick(first, "load", "Back"),
  pick("Choose project", "refresh", "Back"),
  pick("Choose project", "root", "Back"),
  input("Search folder on the Rex host", "/work"),
  pick("Choose project", "refresh", "Back"),
  pick("Choose project", back, "Back"),
  pick(first, back, "Back"),
  pick("Launch Shell", nil, "Back"),
})
assert(calls[2][2] == "palette-checkouts" and calls[2][4] == nil)
assert(calls[3][4] == "--refresh" and calls[3][5] == nil)
assert(calls[4][4] == "--project-root=/work")
assert(calls[5][4] == "--project-root=/work" and calls[5][5] == "--refresh")
assert(#mutations() == 0)

-- A failed refresh or folder change leaves the current list and root intact.
invoke("launch", {
  pick(programs, "shell", root_back),
  pick("Launch Shell", "checkout", "Back"),
  pick(first, "load", "Back"),
  state_step("Choose project", "refresh", function()
    fail_discovery = true
  end),
  state_step("Project discovery failed — retry or choose a path", "root", function(items)
    check(items, "root", "subtitle", "/home")
    check(items, "/work/other", "title", "work/other")
    fail_discovery = true
  end),
  input("Search folder on the Rex host", "/work"),
  state_step("Project discovery failed — retry or choose a path", "refresh", function(items)
    check(items, "root", "subtitle", "/home")
  end),
  pick("Choose project", back, "Back"),
  pick(first, back, "Back"),
  pick("Launch Shell", nil, "Back"),
})
assert(calls[4][4] == "--project-root=/work" and calls[5][4] == "--refresh")
assert(#mutations() == 0)

-- Stale checkout selection never launches a sandbox.
invoke("launch", {
  pick(programs, "shell", root_back),
  pick("Launch Shell", "checkout", "Back"),
  pick(first, "load", "Back"),
  pick("Choose project", "/work/stale", "Back"),
  pick("Checkout unavailable — choose another or refresh", "refresh", "Back"),
  pick("Choose project", back, "Back"),
  pick(first, back, "Back"),
  pick("Launch Shell", nil, "Back"),
})
assert(#mutations() == 0)

-- Launch without checkout or host login by default.
invoke("launch", {
  pick(programs, "codex", "Back"),
  state_step(codex, "private", function(items)
    check(items, "login", "title", "Enable host login in agent")
    check(items, "nested", "subtitle", "Off by default")
  end),
})
local argv = launch_args()
assert(not has_flag(argv, "--use-host-login") and not option(argv, "--mount-git="))
assert(has_flag(argv, "--no-nested-containers"))
-- Save changes, return to the menu, and choose the shared project.
invoke("launch", {
  pick(programs, "codex"),
  pick(codex, "name"),
  input("Sandbox name", "sample-review", "current-auto"),
  state_step(codex, "prompt", function(items)
    check(items, "name", "subtitle", "sample-review")
  end),
  input("Initial prompt (optional)", "Review code"),
  pick(codex, "checkout"),
  pick(first, "load"),
  pick("Choose project", "/work/other"),
  state_step(codex, "login", function(items)
    check(items, "name", "subtitle", "sample-review")
    check(items, "prompt", "subtitle", "Review code")
    check(items, "selected", "title", "Launch with selected checkout")
  end),
  pick(codex, "login"),
  state_step(codex, "selected", function(items)
    check(items, "login", "title", "Enable host login in agent")
  end),
})
argv = launch_args()
assert(
  option(argv, "--name=") == "sample-review"
    and option(argv, "--prompt=") == "Review code"
    and option(argv, "--mount-git=") == "/work/other"
    and not has_flag(argv, "--use-host-login")
)
-- Claude needs an explicit login file; cancellation returns to launch and does nothing.
invoke("launch", {
  pick(programs, "claude"),
  pick("Launch Claude Code", "login"),
  pick("Launch Claude Code", "private"),
  input("Claude setup-token file", nil),
  pick("Launch Claude Code", nil),
})
assert(#mutations() == 0)
invoke("launch", {
  pick(programs, "claude"),
  pick("Launch Claude Code", "login"),
  pick("Launch Claude Code", "private"),
  input("Claude setup-token file", "/fixture/token"),
})
argv = launch_args()
assert(has_flag(argv, "--use-host-login") and option(argv, "--login-file=") == "/fixture/token")
-- Back from an agent to Shell must clear host login.
invoke("launch", {
  pick(programs, "codex"),
  pick(codex, "login"),
  pick(codex, "__back"),
  pick(programs, "shell"),
  pick("Launch Shell", "current"),
})
argv = launch_args()
assert(
  not has_flag(argv, "--use-host-login")
    and not option(argv, "--agent=")
    and option(argv, "--mount-git=") == "/work/current"
)

-- Enabling host login again must not reuse a file cleared on disable.
invoke("launch", {
  pick(programs, "claude"),
  pick("Launch Claude Code", "login"),
  pick("Launch Claude Code", "login_file"),
  input("Claude setup-token file", "/fixture/old"),
  pick("Launch Claude Code", "login"),
  pick("Launch Claude Code", "login"),
  pick("Launch Claude Code", "private"),
  input("Claude setup-token file", "/fixture/new"),
})
argv = launch_args()
assert(option(argv, "--login-file=") == "/fixture/new")

-- Changing agents discards the old credential file.
invoke("launch", {
  pick(programs, "claude"),
  pick("Launch Claude Code", "login"),
  pick("Launch Claude Code", "login_file"),
  input("Claude setup-token file", "/fixture/old"),
  pick("Launch Claude Code", back),
  pick(programs, "opencode"),
  pick("Launch OpenCode", "login"),
  pick("Launch OpenCode", "current"),
  input("OpenCode credential export file", "/fixture/export"),
})
argv = launch_args()
assert(option(argv, "--agent=") == "opencode" and option(argv, "--login-file=") == "/fixture/export")

-- Use the name for the launch target unless the user enters a name.
for _, scenario in ipairs({
  { id = "current", name = "current-auto", checkout = "/work/current" },
  { id = "selected", name = "other-auto", checkout = "/work/other" },
  { id = "private", name = "current-auto" },
}) do
  invoke("launch", {
    pick(programs, "shell"),
    pick("Launch Shell", "checkout"),
    pick(first, "load"),
    pick("Choose project", "/work/other"),
    pick("Launch Shell", scenario.id),
  })
  argv = launch_args()
  assert(option(argv, "--name=") == scenario.name and option(argv, "--mount-git=") == scenario.checkout)
end

-- Clear the chosen checkout without losing the current one.
invoke("launch", {
  pick(programs, "shell"),
  pick("Launch Shell", "checkout"),
  pick(first, "load"),
  pick("Choose project", "/work/other"),
  pick("Launch Shell", "checkout"),
  pick("Choose project", "clear"),
  state_step("Launch Shell", "current", function(items)
    for _, item in ipairs(items) do
      assert(item.id ~= "selected")
    end
  end),
})
argv = launch_args()
assert(option(argv, "--name=") == "current-auto" and option(argv, "--mount-git=") == "/work/current")

-- A blank prompt clears the prior text and stays out of launch arguments.
invoke("launch", {
  pick(programs, "codex"),
  pick(codex, "prompt"),
  input("Initial prompt (optional)", "Review code"),
  pick(codex, "prompt"),
  input("Initial prompt (optional)", "  ", "Review code"),
  state_step(codex, "private", function(items)
    check(items, "prompt", "subtitle", "None")
  end),
})
argv = launch_args()
assert(option(argv, "--prompt=") == nil)

-- Clear a saved login file, then require a new one to launch.
invoke("launch", {
  pick(programs, "claude"),
  pick("Launch Claude Code", "login"),
  pick("Launch Claude Code", "login_file"),
  input("Claude setup-token file", "/fixture/old"),
  pick("Launch Claude Code", "login_file"),
  input("Claude setup-token file", "  ", "/fixture/old"),
  pick("Launch Claude Code", "private"),
  input("Claude setup-token file", "/fixture/new"),
})
argv = launch_args()
assert(option(argv, "--login-file=") == "/fixture/new")

-- Stopping a sandbox named 'back' must not collide with the navigation row.
invoke("stop", {
  pick("Stop Agent Sandbox", "back", root_back),
  pick("Stop back?", back, "Back"),
  pick("Stop Agent Sandbox", back, root_back),
})
assert(#mutations() == 0)
invoke("start", { pick("Start Agent Sandbox", back, root_back) })
assert(#mutations() == 0)

print("Rex block workflows preserve launch choices, refresh scope and lifecycle confirmation")
