-- Check menu choices with test data.
local workflow = rex and rex.args and rex.args.workflow or arg[1] or "rex/agent_sandbox/workflows.lua"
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
local pane = { name = "zsh", cwd = "/work/current" }
local records = {}
local mock = {
  call = function(method, args)
    if method == "server.status" then
      return { host_id = "fixture", listeners = { { transport = "unix", endpoint = local_endpoint } } }
    elseif method == "session.list_blocks" then
      assert(args.session_id == client.session_id)
      return {
        blocks = {
          { block_id = "remote", host_id = "other", creator_name = "com.superlogical.terminal" },
          { block_id = "other", host_id = "fixture", creator_name = "com.superlogical.terminal" },
          { block_id = client.block_id, host_id = "fixture", creator_name = "com.superlogical.terminal" },
        },
      }
    elseif method == "com.superlogical.terminal.program_status" then
      assert(args.session_id == client.session_id and args.block_id ~= "remote")
      return { records = records[args.block_id] or {} }
    elseif method == "com.superlogical.terminal.process" then
      assert(args.block_id == client.block_id)
      return { foreground = pane }
    end
    error("Unexpected Rex call: " .. method)
  end,
  json = {
    decode = function(value)
      return value
    end,
  },
  exec = function(argv, timeout)
    assert(type(timeout) == "number")
    calls[#calls + 1] = { unpack(argv) }
    if argv[2] == "palette-context" then
      local checkout = option(argv, "--mount-git=")
      local wrapped = option(argv, "--rex-pid=") == "1234"
      if wrapped then
        checkout = "/work/current"
      end
      return reply({
        checkout = checkout ~= "/work/stale" and checkout or false,
        name = checkout == "/work/current" and "current-auto"
          or checkout == "/work/other" and "other-auto"
          or "sandbox-auto",
        defaults = { cpus = "4", memory = "4G", dns = "192.0.2.1", home = "/fixture/home" },
        git = { GIT_AUTHOR_NAME = "Author", GIT_COMMITTER_NAME = "Committer" },
        programs = {
          { id = "shell", title = "Shell" },
          { id = "codex", title = "Codex" },
          { id = "claude", title = "Claude Code" },
          { id = "opencode", title = "OpenCode" },
          { id = "agy", title = "Antigravity" },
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
  exec = function(argv, timeout)
    local result = mock.exec(argv, timeout)
    if result.timed_out then
      return nil, "timed out"
    end
    return result.stdout.data
  end,
})
local function invoke(verb, prompts)
  steps, calls = prompts, {}
  local result = controls[verb](client, { host_id = "fixture" })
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
local form = "Launch sandbox"
local first = "Checkout"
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
invoke("launch", { pick(form, back, root_back) })
assert(#mutations() == 0)

-- Refresh keeps the search root, then Back returns to the launch options.
invoke("launch", {
  pick(form, "checkout", "Back"),
  pick(first, "load", "Back"),
  pick("Choose project", "refresh", "Back"),
  pick("Choose project", "root", "Back"),
  input("Search folder on the Rex host", "/work"),
  pick("Choose project", "refresh", "Back"),
  pick("Choose project", back, "Back"),
  pick(first, back, "Back"),
  pick(form, nil, "Back"),
})
assert(calls[2][2] == "palette-checkouts" and calls[2][4] == nil)
assert(calls[3][4] == "--refresh" and calls[3][5] == nil)
assert(calls[4][4] == "--project-root=/work")
assert(calls[5][4] == "--project-root=/work" and calls[5][5] == "--refresh")
assert(#mutations() == 0)

-- A failed refresh or folder change leaves the current list and root intact.
invoke("launch", {
  pick(form, "checkout", "Back"),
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
  pick(form, nil, "Back"),
})
assert(calls[4][4] == "--project-root=/work" and calls[5][4] == "--refresh")
assert(#mutations() == 0)

-- Stale checkout selection never launches a sandbox.
invoke("launch", {
  pick(form, "checkout", "Back"),
  pick(first, "load", "Back"),
  pick("Choose project", "/work/stale", "Back"),
  pick("Checkout unavailable — choose another or refresh", "refresh", "Back"),
  pick("Choose project", back, "Back"),
  pick(first, back, "Back"),
  pick(form, nil, "Back"),
})
assert(#mutations() == 0)

for name, title in pairs({
  codex = "Codex",
  claude = "Claude Code",
  opencode = "OpenCode",
  agy = "Antigravity",
  zsh = "Shell",
}) do
  records = { [client.block_id] = { { app = name } } }
  invoke("launch", {
    state_step(form, "program", function(items)
      check(items, "program", "value", title)
      check(items, "checkout", "detail", "Read/write: /work/current")
    end),
    pick("Program", back),
    state_step(form, back, function(items)
      check(items, "program", "value", title)
    end),
  })
  assert(#mutations() == 0)
end

-- A short task in the pane does not change the session’s agent.
pane.name = "opencode"
local function check_program(expected)
  invoke("launch", {
    state_step(form, back, function(items)
      check(items, "program", "value", expected)
      check(items, "checkout", "detail", "Read/write: /work/current")
    end),
  })
end
records = {}
check_program("Shell")
records.other = { { app = "codex" }, { app = "codex" } }
check_program("Codex")
records[client.block_id] = { { app = "wrapper", effective_app = "claude-code" } }
check_program("Claude Code")
records[client.block_id] = {}
records.other[2] = { app = "claude-code" }
check_program("Shell")

-- A Mac login wrapper may hide the folder.
records = { [client.block_id] = { { app = "codex" } } }
pane = { name = "login", pid = 1234 }
invoke("launch", {

  state_step(form, "launch", function(items)
    check(items, "program", "value", "Codex")
    check(items, "login", "value", "Enabled")
    check(items, "nested", "value", "Disabled")
    check(items, "checkout", "detail", "Read/write: /work/current")
    check(items, "name", "value", "current-auto")
    check(items, "prompt", "value", "")
  end),
})
local argv = launch_args()
assert(option(argv, "--agent=") == "codex")
records = {}
pane = { name = "zsh", cwd = "/work/current" }
assert(has_flag(argv, "--use-host-login") and option(argv, "--mount-git=") == "/work/current")
assert(has_flag(argv, "--no-nested-containers"))
invoke("launch", {
  pick(form, "program"),
  pick("Program", "codex"),
  pick(form, "login"),
  pick(form, "checkout"),
  pick(first, "none"),
  pick(form, "nested"),
  state_step(form, "launch", function(items)
    check(items, "login", "value", "Disabled")
    check(items, "nested", "value", "Enabled")
    check(items, "checkout", "value", "None")
  end),
})
argv = launch_args()
assert(not has_flag(argv, "--use-host-login") and not option(argv, "--mount-git="))
assert(not has_flag(argv, "--no-nested-containers"))
-- Save changes, return to the menu, and choose the shared project.
invoke("launch", {
  pick(form, "program"),
  pick("Program", "codex"),
  pick(form, "name"),
  input("Sandbox name", "sample-review", "current-auto"),
  state_step(form, "prompt", function(items)
    check(items, "name", "value", "sample-review")
  end),
  input("Initial prompt (optional)", "Review code"),
  pick(form, "checkout"),
  pick(first, "load"),
  pick("Choose project", "/work/other"),
  state_step(form, "login", function(items)
    check(items, "name", "value", "sample-review")
    check(items, "prompt", "value", "Review code")
    check(items, "checkout", "detail", "Read/write: /work/other")
  end),
  state_step(form, "launch", function(items)
    check(items, "login", "value", "Disabled")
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
  pick(form, "program"),
  pick("Program", "claude"),
  pick(form, "launch"),
  input("Claude setup-token file", nil),
  pick(form, nil),
})
assert(#mutations() == 0)
invoke("launch", {
  pick(form, "program"),
  pick("Program", "claude"),
  pick(form, "launch"),
  input("Claude setup-token file", "/fixture/token"),
})
argv = launch_args()
assert(has_flag(argv, "--use-host-login") and option(argv, "--login-file=") == "/fixture/token")
-- Switching to Shell clears host login.
invoke("launch", {
  pick(form, "program"),
  pick("Program", "codex"),
  pick(form, "program"),
  pick("Program", "shell"),
  pick(form, "launch"),
})
argv = launch_args()
assert(
  not has_flag(argv, "--use-host-login")
    and not option(argv, "--agent=")
    and option(argv, "--mount-git=") == "/work/current"
)

-- Enabling host login again must not reuse a file cleared on disable.
invoke("launch", {
  pick(form, "program"),
  pick("Program", "claude"),
  pick(form, "login_file"),
  input("Claude setup-token file", "/fixture/old"),
  pick(form, "login"),
  pick(form, "login"),
  pick(form, "launch"),
  input("Claude setup-token file", "/fixture/new"),
})
argv = launch_args()
assert(option(argv, "--login-file=") == "/fixture/new")

-- Changing agents discards the old credential file.
invoke("launch", {
  pick(form, "program"),
  pick("Program", "claude"),
  pick(form, "login_file"),
  input("Claude setup-token file", "/fixture/old"),
  pick(form, "program"),
  pick("Program", "opencode"),
  pick(form, "launch"),
  input("OpenCode credential export file", "/fixture/export"),
})
argv = launch_args()
assert(option(argv, "--agent=") == "opencode" and option(argv, "--login-file=") == "/fixture/export")

-- Changing the checkout updates the suggested name until the user sets one.
for _, scenario in ipairs({
  { id = "current", name = "current-auto", checkout = "/work/current" },
  { id = back, name = "other-auto", checkout = "/work/other" },
  { id = "none", name = "current-auto" },
}) do
  invoke("launch", {
    pick(form, "checkout"),
    pick(first, "load"),
    pick("Choose project", "/work/other"),
    state_step(form, "checkout", function(items)
      check(items, "name", "value", "other-auto")
    end),
    pick(first, scenario.id),
    pick(form, "launch"),
  })
  argv = launch_args()
  assert(option(argv, "--name=") == scenario.name and option(argv, "--mount-git=") == scenario.checkout)
end

-- A blank prompt clears the prior text and stays out of launch arguments.
invoke("launch", {
  pick(form, "program"),
  pick("Program", "codex"),
  pick(form, "prompt"),
  input("Initial prompt (optional)", "Review code"),
  pick(form, "prompt"),
  input("Initial prompt (optional)", "  ", "Review code"),
  state_step(form, "launch", function(items)
    check(items, "prompt", "value", "")
  end),
})
argv = launch_args()
assert(option(argv, "--prompt=") == nil)

-- Clear a saved login file, then require a new one to launch.
invoke("launch", {
  pick(form, "program"),
  pick("Program", "claude"),
  pick(form, "login_file"),
  input("Claude setup-token file", "/fixture/old"),
  pick(form, "login_file"),
  input("Claude setup-token file", "  ", "/fixture/old"),
  pick(form, "launch"),
  input("Claude setup-token file", "/fixture/new"),
})
argv = launch_args()
assert(option(argv, "--login-file=") == "/fixture/new")

local git, resources, sharing = "Git commit identity", "Resources and startup", "Sharing and ports"
invoke("launch", {
  pick(form, "git"),
  state_step(git, "git-name", function(items)
    check(items, "git-name", "detail", "Author: Author   Committer: Committer")
  end),
  input("Git name", "Test User"),
  pick(git, "git-email"),
  input("Git email", "test@example.invalid"),
  pick(git, back),
  pick(form, "resources"),
  state_step(resources, "cpus", function(items)
    check(items, "cpus", "value", "4")
    check(items, "memory", "value", "4G")
    check(items, "dns", "value", "192.0.2.1")
    check(items, "rm", "value", "Disabled")
  end),
  input("CPUs", "6"),
  pick(resources, "memory"),
  input("Memory", "8G"),
  pick(resources, "dns"),
  input("DNS", "192.0.2.2"),
  pick(resources, "image"),
  input("Image", "fixture:test"),
  pick(resources, "terminal"),
  input("Terminal name", "review"),
  pick(resources, "rm"),
  pick(resources, "exec"),
  pick("Custom command", "add"),
  input("Custom command", "echo"),
  pick("Custom command", "add"),
  input("Custom command", "two words"),
  pick("Custom command", back),
  pick(resources, back),
  pick(form, "sharing"),
  pick(sharing, "mount-skills"),
  pick(sharing, "home"),
  input("Host home", "/fixture/other"),
  pick(sharing, "mount-codex-auth"),
  pick(sharing, "publish"),
  pick("TCP ports", "add"),
  input("TCP ports", "3000:80"),
  pick("TCP ports", "add"),
  input("TCP ports", "3001:81"),
  pick("TCP ports", back),
  pick(sharing, "volume"),
  pick("Directory mounts", "add"),
  input("Directory mounts", "/tmp/in:/data:ro"),
  pick("Directory mounts", "add"),
  input("Directory mounts", "/tmp/out:/results:rw"),
  pick("Directory mounts", "1"),
  input("Directory mounts", "", "/tmp/in:/data:ro"),
  pick("Directory mounts", back),
  pick(sharing, back),
  pick(form, "launch"),
})
argv = launch_args()
for _, flag in ipairs({
  "--git-name=Test User",
  "--git-email=test@example.invalid",
  "--cpus=6",
  "--memory=8G",
  "--dns=192.0.2.2",
  "--image=fixture:test",
  "--terminal=review",
  "--rm",
  "--mount-skills",
  "--home=/fixture/other",
  "--mount-codex-auth",
  "--publish=3000:80",
  "--publish=3001:81",
  "--volume=/tmp/out:/results:rw",
}) do
  assert(has_flag(argv, flag), flag)
end
assert(not has_flag(argv, "--volume=/tmp/in:/data:ro"))
assert(argv[#argv - 2] == "--exec" and argv[#argv - 1] == "echo" and argv[#argv] == "two words")

invoke("launch", {
  pick(form, "resources"),
  pick(resources, "cpus"),
  input("CPUs", "2"),
  pick(resources, "cpus"),
  input("CPUs", "", "2"),
  pick(resources, back),
  pick(form, "checkout"),
  pick(first, "none"),
  pick(form, "git"),
  state_step(git, back, function(items)
    check(items, "git-name", "value", "Unset")
  end),
  pick(form, "launch"),
})
argv = launch_args()
assert(not option(argv, "--cpus=") and not option(argv, "--git-name=") and not option(argv, "--dns="))
assert(not has_flag(argv, "--rm") and not has_flag(argv, "--mount-skills") and not has_flag(argv, "--mount-codex-auth"))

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
