local spec
local fail_call = false
local allow_close = false
local endpoint = "unix:///fixture/rex.sock"
local redraws = 0
local request

local mock = {
  tui = {
    style = function()
      return function(text)
        return text
      end
    end,
  },
  block_type = function(definition)
    spec = definition
  end,
  call = function(method)
    if method == "block.close" then
      return allow_close and {} or nil
    elseif method == "server.version" then
      if fail_call then
        error("fixture failure")
      end
      return { rex_version = "1.1.0-preview.4" }
    elseif method == "server.status" then
      return { host_id = "fixture", listeners = { { transport = "unix", endpoint = endpoint } } }
    elseif method == "session.describe_block" then
      return { block = { host_id = "fixture" } }
    end
    error("Unexpected Rex call: " .. method)
  end,
  exec = function(argv, options)
    request = { argv = argv, env = options.env }
    return { timed_out = true }
  end,
}

local block_path = rex and rex.args and rex.args.block or arg[1] or "rex/agent_sandbox/block.lua"
local source = assert(loadfile(block_path))
setfenv(source, setmetatable({ rex = mock }, { __index = _G }))
source("fixture-launcher", function()
  return {}
end, "fixture")

local block = {
  id = "fixture-block",
  options = { session_id = "fixture-session" },
  cache = {},
  redraw = function()
    redraws = redraws + 1
  end,
}
spec.create(block)

assert(spec.key(block, { key = "esc" }))
assert(not block.cache.busy and block.cache.status:find("Could not close", 1, true))
assert(spec.key(block, { key = "down" }) and block.cache.index == 2)

local typed
block.cache.view = "input"
block.cache.field = {
  key = function(_, event)
    typed = event.text
  end,
}
assert(spec.key(block, { key = "a", text = "a" }) and typed == "a")

fail_call = true
spec.methods.open_screen.run(block, { screen = "inspect" })
assert(not block.cache.busy and block.cache.status:find("could not complete", 1, true))
fail_call = false
spec.methods.open_screen.run(block, { screen = "inspect" })
assert(not block.cache.busy and block.cache.status:find("timed out", 1, true))
assert(request.argv[2] == "rex-preview" and request.env.REX_SERVER == endpoint)
assert(request.env.PATH:find(":/opt/homebrew/bin:/usr/local/bin", 1, true))
assert(request.env.PATH:find(":" .. os.getenv("HOME") .. "/.local/bin", 1, true))

spec.key(block, { key = "esc" })
allow_close = true
local before_close = redraws
assert(spec.key(block, { key = "esc" }))
assert(not block.cache.busy and redraws == before_close)

return { ok = true }
