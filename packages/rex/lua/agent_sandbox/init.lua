local M = {}

local function absolute(path)
  return type(path) == "string" and path:sub(1, 1) == "/" and not path:find("%c")
end

local function probe(launcher, version)
  local reply = rex.exec({ launcher or "agent-sandbox", "plugin-info", "--json" }, { timeout = 2 })
  if not reply then
    error("Install the Agent Sandbox " .. version .. " release on the Rex server PATH or set opts.launcher.", 0)
  end
  if reply.timed_out then
    error("Agent Sandbox launcher timed out while checking its release package.", 0)
  end
  local result = rex.json.decode(reply.stdout or "")
  local info = type(result) == "table" and result.data
  if not reply.ok or type(info) ~= "table" or result.ok ~= true then
    local failure = type(result) == "table" and result.command == "plugin-info" and result.error
    local message = type(failure) == "table" and failure.message
    if type(message) == "string" and message ~= "" then
      error("Agent Sandbox launcher: " .. message:gsub("%c", " "), 0)
    end
    error("Agent Sandbox launcher could not report its package. Check agent-sandbox plugin-info --json.", 0)
  end
  if info.version ~= version then
    error(
      "Agent Sandbox Lua needs release " .. version .. ", but the launcher reported " .. tostring(info.version) .. ".",
      0
    )
  end
  local dir = absolute(info.launcher) and info.launcher:match("^(.*)/[^/]+$")
  if not dir or not absolute(info.root) or (dir == "" and "/" or dir) ~= info.root then
    error("Agent Sandbox launcher returned invalid path information.", 0)
  end
  return info.launcher
end

function M.setup(opts, ctx)
  if not rex.plugin then
    error("Agent Sandbox needs Rex Server 1.1 (preview 4 or later).", 0)
  end
  assert(type(opts) == "table", "Agent Sandbox needs an Amber options table.")
  for key in pairs(opts) do
    assert(key == "launcher", "Unknown Agent Sandbox option: " .. tostring(key))
  end
  local launcher = opts.launcher
  if launcher ~= nil and not absolute(launcher) then
    error("Set Agent Sandbox opts.launcher to an absolute executable path.", 0)
  end

  assert(ctx and absolute(ctx.dir), "Agent Sandbox needs an Amber checkout directory.")
  local file = assert(io.open(ctx.dir .. "/package.json", "r"))
  local contents = file:read("*a")
  file:close()
  local manifest = rex.json.decode(contents)
  assert(type(manifest) == "table" and manifest.name == "agent-sandbox", "Expected the Agent Sandbox package manifest.")
  local version = manifest.version
  assert(type(version) == "string" and version ~= "", "Agent Sandbox checkout has no version.")

  local binary = probe(launcher, version)
  local cli = rex.exec({ "rex", "version" }, { timeout = 2, stdout = false, stderr = false })
  if not cli then
    error("Agent Sandbox could not find the Rex CLI. Add rex to the server PATH.", 0)
  end
  if not cli.ok then
    error("The Rex CLI on the server PATH failed to report its version.", 0)
  end
  rex.plugin({
    name = "agent-sandbox-control",
    module = "agent_sandbox.block",
    settings = { launcher = binary, version = version, revision = ctx.commit },
  })
  require("agent_sandbox.control-action")(version)
end

return M
