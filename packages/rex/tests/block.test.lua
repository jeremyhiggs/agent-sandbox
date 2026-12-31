local spec
local fail_call = false
local allow_close = false
local endpoint = "unix:///fixture/rex.sock"
local redraws = 0
local request
local guests = {}

local mock = {
  text = {
    width = function(text)
      return select(2, text:gsub("[^\128-\191]", ""))
    end,
  },
  tui = {
    style = function(style)
      return function(text)
        return { text = text, style = style }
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
  json = {
    decode = function(value)
      return value
    end,
  },
  exec = function(argv, options)
    if argv[2] == "palette-sandboxes" then
      return { ok = true, stdout = { ok = true, data = { sandboxes = guests } } }
    end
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
local function check_footer(width, first)
  local seen = {}
  spec.draw(block, {
    width = width,
    height = 20,
    print = function(_, x, y, key, label)
      if y >= first and label then
        assert(key.style.bold and not label.style.bold)
        assert(key.style.fg == nil and label.style.fg.dark and label.style.fg.light)
        assert(label.style.fg.dark ~= label.style.fg.light)
        assert(x + mock.text.width(key.text .. label.text) - 1 <= width)
        seen[key.text] = { label.text, y }
      end
    end,
  })
  assert(seen["↑↓"][2] == first and seen.enter[1] == " open")
  assert(seen["ctrl+r"][1] == " refresh" and seen.esc[1] == " close")
  assert(seen["ctrl+q"][2] == 20)
end
check_footer(43, 19)
check_footer(100, 20)

local function check_form(height)
  local cells = {}
  local form = {
    view = "menu",
    heading = "Launch sandbox",
    worker = true,
    index = 5,
    items = {
      { id = "__back", title = "Back" },
      { id = "program", title = "Program", value = "Codex" },
      { id = "checkout", title = "Checkout", value = "None" },
      { id = "nested", title = "Nested containers", value = "Disabled" },
      { id = "launch", title = "Launch sandbox", detail = "Read/write: project" },
    },
  }
  spec.draw({ cache = form }, {
    width = 42,
    height = height,
    print = function(_, x, y, first, second)
      local cell = second or first
      if type(cell) == "table" then
        cells[cell.text] = { x = x, y = y, style = cell.style }
      end
    end,
  })
  assert(cells.Codex.x == cells.None.x and cells.Codex.x < cells.Disabled.x)
  assert(cells.Codex.style.fg ~= cells.Disabled.style.fg)
  local launch = cells["Launch sandbox"]
  assert(launch.style.bg and launch.y < cells[" launch"].y)
  assert(launch.y - cells.Disabled.y == (height >= 20 and 2 or 1))
end
check_form(12)
check_form(24)

local menu = block.cache.items
assert(#menu == 3 and menu[2].disabled and menu[3].disabled)
assert(menu[2].title == "Start a stopped sandbox (0)")
spec.key(block, { key = "down" })
assert(block.cache.index == 1)
guests = { { state = "running", inspectSession = "other" }, { state = "running" } }
spec.key(block, { key = "ctrl+r" })
menu = block.cache.items
assert(#menu == 3 and menu[3].title == "Stop a running sandbox (2)")
spec.key(block, { key = "down" })
assert(block.cache.index == 3)
guests[1] = { state = "stopped", inspectSession = "fixture-session" }
spec.key(block, { key = "ctrl+r" })
menu = block.cache.items
assert(menu[4].id == "inspect" and menu[2].title == "Start a stopped sandbox (1)")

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

allow_close = true
local before_cancel = redraws
spec.key(block, { key = "ctrl+q" })
assert(redraws == before_cancel)
allow_close = false
fail_call = true
spec.methods.open_screen.run(block, { screen = "inspect" })
assert(not block.cache.busy and block.cache.status:find("could not complete", 1, true))
fail_call = false
spec.methods.open_screen.run(block, { screen = "inspect" })
assert(not block.cache.busy and block.cache.status:find("timed out", 1, true))
assert(request.argv[2] == "rex-preview" and request.env.REX_SERVER == endpoint)
assert(request.env.PATH:find(":/opt/homebrew/bin:/usr/local/bin", 1, true))
assert(request.env.PATH:find(":" .. os.getenv("HOME") .. "/.local/bin", 1, true))

local before_refresh = request
spec.key(block, { key = "ctrl+r" })
assert(request ~= before_refresh and request.argv[2] == "rex-preview")
spec.key(block, { key = "esc" })
allow_close = true
local before_close = redraws
assert(spec.key(block, { key = "esc" }))
assert(not block.cache.busy and redraws == before_close)

return { ok = true }
