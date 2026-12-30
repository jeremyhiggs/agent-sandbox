-- Test picker steps without Rex or a live container.
local palette = rex and rex.args and rex.args.palette or arg[1]
local actions, steps, calls, queued = {}, {}, {}, {}
local local_endpoint = "unix:///fixture/rex.sock"
local remote_context = false
local fail_discovery = false
local client =
  { client_id = "fixture-client", origin = "palette", session_id = "fixture-session", block_id = "fixture-block" }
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
rex = {
  action = function(action)
    actions[action.name] = action.run
  end,
  call = function(method, _args)
    assert(not remote_context, "Remote context must not discover paths or open its socket")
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
      if argv[1] == "/fixture/rex" then
        assert(remote_context and argv[3] == "whoami" and opts.env.REX_SERVER == false)
        return { ok = true, stdout = { endpoint = local_endpoint } }
      end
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
      elseif argv[2] == "rex-preview" then
        assert(opts.env.AGENT_SANDBOX_REX_PREVIEW == "1" and option(argv, "--session=") == client.session_id)
        if option(argv, "--approve=") then
          assert(option(argv, "--approve=") == "review-id")
          return reply({ transferred = true })
        elseif option(argv, "--direction=") then
          assert(option(argv, "--direction=") == "import" and option(argv, "--file=") == "fixture.txt")
          return reply({
            source = "Host fixture.txt",
            destination = "Guest fixture.txt",
            bytes = 8,
            review_id = "review-id",
          })
        end
        return reply({ name = "fixture", state = "running", login = "Guest only", mounts = {}, artifacts = true })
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
  client = {
    queue = function(action, args)
      assert(action == "client.palette.toggle" or (action == "session.select" and args.session_id == "new-session"))
      queued[#queued + 1] = action
    end,
  },
}

local function load_palette(preview)
  local loader = assert(loadfile(palette))
  local env = {
    os = {
      getenv = function(name)
        if name == "AGENT_SANDBOX_REX_PREVIEW" then
          return preview
        end
        return os.getenv(name)
      end,
    },
  }
  setfenv(loader, setmetatable(env, { __index = _G }))
  loader()("/fixture/agent-sandbox", "/fixture/rex")
end
load_palette()
assert(actions.agent_sandbox_inspect == nil)
local function invoke(verb, prompts, context)
  steps, calls, queued = prompts, {}, {}
  local result = actions["agent_sandbox_" .. verb](context or client)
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
local palette_title = "Back to command palette"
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
  assert(#mutations() == 1 and #queued == 1)
  return mutations()[1]
end
-- Back opens the same client's local palette. A remote context does not expose its checkout.
invoke("launch", { pick(programs, back, palette_title) })
assert(#queued == 1 and queued[1] == "client.palette.toggle" and #mutations() == 0)
remote_context = true
invoke(
  "launch",
  { pick(programs, back, palette_title) },
  { server = "remote", client_id = client.client_id, origin = client.origin }
)
assert(#queued == 1 and queued[1] == "client.palette.toggle" and #mutations() == 0)
assert(option(calls[1], "--mount-git=") == nil)
remote_context = false

-- Refresh keeps the search root, then Back returns to the launch options.
invoke("launch", {
  pick(programs, "shell", palette_title),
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
  pick(programs, "shell", palette_title),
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
  pick(programs, "shell", palette_title),
  pick("Launch Shell", "checkout", "Back"),
  pick(first, "load", "Back"),
  pick("Choose project", "/work/stale", "Back"),
  pick("Checkout unavailable — choose another or refresh", "refresh", "Back"),
  pick("Choose project", back, "Back"),
  pick(first, back, "Back"),
  pick("Launch Shell", nil, "Back"),
})
assert(#mutations() == 0)

-- Two choices launch an agent with host login, without sharing a checkout.
invoke("launch", {
  pick(programs, "codex", "Back to command palette"),
  state_step(codex, "private", function(items)
    assert(items[1].title == "Back")
    check(items, "private", "detail", "Using host login")
    check(items, "login", "title", "Disable host login in agent")
  end),
})
local argv = launch_args()
assert(has_flag(argv, "--use-host-login") and not option(argv, "--mount-git="))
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
  pick("Launch Claude Code", "private"),
  input("Claude setup-token file", nil),
  pick("Launch Claude Code", nil),
})
assert(#mutations() == 0 and #queued == 0)
invoke("launch", {
  pick(programs, "claude"),
  pick("Launch Claude Code", "private"),
  input("Claude setup-token file", "/fixture/token"),
})
argv = launch_args()
assert(has_flag(argv, "--use-host-login") and option(argv, "--login-file=") == "/fixture/token")
-- Back from an agent to Shell must clear host login.
invoke(
  "launch",
  { pick(programs, "codex"), pick(codex, "__back"), pick(programs, "shell"), pick("Launch Shell", "current") }
)
argv = launch_args()
assert(
  not has_flag(argv, "--use-host-login")
    and not option(argv, "--agent=")
    and option(argv, "--mount-git=") == "/work/current"
)

-- Enabling host login again must not reuse a file cleared on disable.
invoke("launch", {
  pick(programs, "claude"),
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
  pick("Launch Claude Code", "login_file"),
  input("Claude setup-token file", "/fixture/old"),
  pick("Launch Claude Code", back),
  pick(programs, "opencode"),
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

-- Without a client, cancel without a Back row.
local no_client_step = state_step(programs, nil, function(items)
  for _, item in ipairs(items) do
    assert(item.id ~= back)
  end
end)
invoke("launch", { no_client_step }, { session_id = client.session_id, block_id = client.block_id })
assert(#mutations() == 0 and #queued == 0)

-- Clear a saved login file, then require a new one to launch.
invoke("launch", {
  pick(programs, "claude"),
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
  pick("Stop Agent Sandbox", "back", palette_title),
  pick("Stop back?", back, "Back"),
  pick("Stop Agent Sandbox", back, palette_title),
})
assert(#mutations() == 0 and #queued == 1 and queued[1] == "client.palette.toggle")
invoke("start", { pick("Start Agent Sandbox", back, palette_title) })
assert(#mutations() == 0 and #queued == 1 and queued[1] == "client.palette.toggle")

local ui_input = rex.ui.input
rex.ui.input = nil
load_palette("1")
assert(actions.agent_sandbox_inspect == nil and actions.agent_sandbox_launch ~= nil)
rex.ui.input = ui_input
load_palette("1")
for _, consent in ipairs({ back, "approve" }) do
  local prompts = {
    state_step("fixture", "import", function(items)
      check(items, "state", "title", "Lifecycle: running")
      check(items, "login", "title", "Login sharing: Guest only")
    end),
    input("Non-secret text artifact", "fixture.txt"),
    state_step("Confirm artifact import", consent, function(items)
      assert(items[1].title == "Cancel")
      check(items, "source", "subtitle", "Host fixture.txt")
      check(items, "destination", "subtitle", "Guest fixture.txt")
    end),
  }
  if consent == "approve" then
    prompts[#prompts + 1] = pick("Artifact transferred", "done")
  end
  invoke("inspect", prompts)
  assert(option(calls[2], "--approve=") == nil)
  if consent == back then
    assert(#calls == 2)
  else
    assert(#calls == 3 and option(calls[3], "--approve=") == "review-id")
  end
end
print("Rex palette Back, refresh scopes, retained values and lifecycle boundaries passed")
