-- Exercise the picker transitions without a live client or container runtime.
local palette = rex and rex.args and rex.args.palette or arg[1]
local actions, steps, calls, children, queued = {}, {}, {}, {}, {}
local local_endpoint = "unix:///fixture/rex.sock"
local remote_context = false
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
  exec = setmetatable({
    start = function(argv, opts)
      assert(opts.detach and opts.env.REX_SERVER == local_endpoint)
      assert(argv[1] == "/fixture/rex" and argv[4] == local_endpoint and argv[6] == client.client_id)
      assert(argv[9]:find("client.palette.toggle", 1, true))
      children[#children + 1] = argv
      return {}
    end,
  }, {
    __call = function(_, argv, opts)
      if argv[1] == "/fixture/rex" then
        assert(remote_context and argv[3] == "whoami" and opts.env.REX_SERVER == false)
        return { ok = true, stdout = { endpoint = local_endpoint } }
      end
      assert(opts.env.REX_SERVER == local_endpoint)
      calls[#calls + 1] = argv
      if argv[2] == "palette-context" then
        local checkout = option(argv, "--mount-git=")
        return reply({
          checkout = checkout ~= "/work/stale" and checkout or false,
          name = "sample",
          programs = { { id = "shell", title = "Shell" }, { id = "claude", title = "Claude" } },
        })
      elseif argv[2] == "palette-checkouts" then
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
      assert(action == "session.select" and args.session_id == "new-session")
      queued[#queued + 1] = action
    end,
  },
}

dofile(palette)("/fixture/agent-sandbox", "/fixture/rex")
local function invoke(verb, prompts, context)
  steps, calls, children, queued = prompts, {}, {}, {}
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
local first = "Share a Git checkout with the sandbox?"
local programs = "Launch Agent Sandbox: Program"
local back = "__back"
local palette_title = "Back to command palette"

-- A first-step Back reopens exactly the originating client's local palette.
invoke("launch", { pick(first, back, palette_title) })
assert(#children == 1 and #mutations() == 0)
remote_context = true
invoke(
  "launch",
  { pick(first, back, palette_title) },
  { server = "remote", client_id = client.client_id, origin = client.origin }
)
assert(#children == 1 and #mutations() == 0)
assert(option(calls[1], "--mount-git=") == nil)
remote_context = false

-- The checkout listing carries its search scope correctly into refreshes.
invoke("launch", {
  pick(first, "load", palette_title),
  pick("Choose project", "refresh", "Back"),
  pick("Choose project", "root", "Back"),
  input("Search folder on the Rex host", "/work"),
  pick("Choose project", "refresh", "Back"),
  pick("Choose project", back, "Back"),
  pick(first, back, palette_title),
})
assert(calls[2][2] == "palette-checkouts" and calls[2][4] == nil)
assert(calls[3][4] == "--refresh" and calls[3][5] == nil)
assert(calls[4][4] == "--project-root=/work")
assert(calls[5][4] == "--project-root=/work" and calls[5][5] == "--refresh")
assert(#mutations() == 0)

-- Back from confirmation preserves prior text. Changing a login choice clears
-- that choice's credential path. Selecting the confirmed row is the only mutation.
invoke("launch", {
  pick(first, "current", palette_title),
  pick(programs, "claude", "Back"),
  input("Sandbox name", "my-sandbox"),
  pick("Agent login", "share", "Back"),
  input("Private Claude setup-token file", "/fixture/token"),
  input("Initial prompt (optional)", "task"),
  pick("Confirm sandbox launch", back, "Back"),
  input("Initial prompt (optional)", nil, "task"),
  input("Private Claude setup-token file", nil, "/fixture/token"),
  pick("Agent login", back, "Back"),
  input("Sandbox name", nil, "my-sandbox"),
  pick(programs, back, "Back"),
  pick(first, "current", palette_title),
  pick(programs, "claude", "Back"),
  input("Sandbox name", "my-sandbox", "my-sandbox"),
  pick("Agent login", "private", "Back"),
  input("Initial prompt (optional)", "task", "task"),
  pick("Confirm sandbox launch", "launch", "Back"),
  pick("Created sandbox my-sandbox", "done", palette_title),
})
local changes = mutations()
assert(#changes == 1 and #queued == 1)
assert(
  table.concat(changes[1], " ")
    == "/fixture/agent-sandbox run --rex --json --name=my-sandbox --mount-git=/work/current --agent=claude --prompt=task"
)

-- A stale cached checkout stays in the project picker so it can be refreshed.
invoke("launch", {
  pick(first, "load", palette_title),
  pick("Choose project", "/work/stale", "Back"),
  pick("Checkout unavailable — choose another or refresh", "refresh", "Back"),
  pick("Choose project", back, "Back"),
  pick(first, nil, palette_title),
})
assert(#mutations() == 0)

-- Stopping a sandbox named 'back' must not collide with the navigation row.
invoke("stop", {
  pick("Stop Agent Sandbox", "back", palette_title),
  pick("Stop back?", back, "Back"),
  pick("Stop Agent Sandbox", back, palette_title),
})
assert(#mutations() == 0 and #children == 1)
invoke("start", { pick("Start Agent Sandbox", back, palette_title) })
assert(#mutations() == 0 and #children == 1)
print("Rex palette Back, refresh scopes, retained values and lifecycle boundaries passed")
