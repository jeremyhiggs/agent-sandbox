local title = rex.tui.style({ bold = true, fg = "#eceff4" })
local muted = rex.tui.style({ dim = true })
local selected_row = rex.tui.style({ fg = "#ffffff", bg = "#3b4252", bold = true })
local value_style = rex.tui.style({ fg = "#a9c5e9" })
local selected_value = rex.tui.style({ fg = "#c4e4ff", bg = "#3b4252" })
local marker = rex.tui.style({ fg = "#ebcb8b", bg = "#3b4252", bold = true })
local divider = rex.tui.style({ fg = "#465267" })
local positive = rex.tui.style({ fg = "#98decb", bold = true })
local warning = rex.tui.style({ fg = "#ffad9e", bold = true })
local selected_launch = rex.tui.style({ fg = "#acf3dc", bg = "#3b4252", bold = true })
local selected_stop = rex.tui.style({ fg = "#ffb9ae", bg = "#3b4252", bold = true })
local action = rex.tui.style({ fg = "#a2adc2" })
local shortcut_key = rex.tui.style({ bold = true })
local shortcut_action = rex.tui.style({ fg = { dark = "#88c0d0", light = "#22647a" } })
local toggles = { nested = true, login = true, rm = true, ["mount-skills"] = true, ["mount-codex-auth"] = true }
local flavor = "dev.agent-sandbox.control"

local function clean(text)
  return (text:gsub("[%z\1-\31\127]", function(character)
    return string.format("\\x%02X", character:byte())
  end))
end

local function connection(self, origin)
  local version = rex.call("server.version", {})
  local value = version and version.rex_version or ""
  local major, minor, patch, suffix = value:match("^v?(%d+)%.(%d+)%.(%d+)(.*)$")
  local preview = suffix and suffix:match("^%-preview%.(%d+)")
  if
    not major
    or tonumber(major) < 1
    or (major == "1" and tonumber(minor) < 1)
    or (major == "1" and minor == "1" and patch == "0" and suffix:sub(1, 1) == "-" and (tonumber(preview) or 0) < 4)
  then
    return nil, "Agent Sandbox needs Rex Server 1.1 (preview 4 or later)."
  end
  local server = rex.call("server.status", {})
  local endpoint
  for _, listener in ipairs(server and server.listeners or {}) do
    if listener.transport ~= "unix" then
      return nil, "Agent Sandbox requires a local Rex server with Unix listeners only."
    end
    if type(listener.endpoint) == "string" and listener.endpoint:sub(1, 8) == "unix:///" then
      endpoint = endpoint or listener.endpoint
    end
  end
  if not endpoint then
    return nil, "Agent Sandbox requires a local Rex Unix socket."
  end
  local assigned = rex.call("session.describe_block", {
    session_id = self.options.session_id,
    block_id = origin or self.id,
  })
  if not assigned or not assigned.block or assigned.block.host_id ~= server.host_id then
    return nil, "Open the block in the local Rex session."
  end
  return endpoint, server
end

local function setup(launcher, workflows, build)
  local path = (os.getenv("PATH") or "/usr/bin:/bin") .. ":/opt/homebrew/bin:/usr/local/bin"
  local home_dir = os.getenv("HOME")
  if home_dir then
    path = path .. ":" .. home_dir .. "/.local/bin"
  end

  local function yield(kind)
    return function(...)
      return coroutine.yield({ kind = kind, args = { ... } })
    end
  end
  local flows =
    workflows(launcher, { pick = yield("pick"), input = yield("input"), exec = yield("exec"), call = yield("call") })

  local function exec(argv, endpoint, timeout)
    local reply = rex.exec(argv, {
      env = { REX_SERVER = endpoint, AGENT_SANDBOX_REX_PREVIEW = "1", PATH = path },
      timeout = timeout,
    })
    if reply and reply.timed_out then
      return nil, "Agent Sandbox timed out. Check its status before retrying."
    end
    local result = reply and rex.json.decode(reply.stdout or "")
    if reply and reply.ok and type(result) == "table" and result.ok then
      return result.data
    end
    local err = type(result) == "table" and result.error
    return nil,
      type(err) == "table" and err.message or "Agent Sandbox did not answer. Check its status before retrying."
  end

  local function show_menu(ui, heading, items, filter)
    ui.view, ui.heading, ui.items, ui.index = "menu", heading, items, 1
    ui.field = filter and rex.tui.field({ text = "" }) or nil
  end

  local function list_sandboxes(self, origin)
    local endpoint, reason = connection(self, origin)
    if not endpoint then
      return nil, reason
    end
    return exec({ launcher, "palette-sandboxes", "--rex", "--json" }, endpoint, 60)
  end

  local function home(self, status, origin)
    local ui = self.cache
    local ok, listing, reason = pcall(list_sandboxes, self, origin)
    if not ok then
      listing, reason = nil, "Could not load sandboxes."
    end
    local counts = { running = 0, stopped = 0 }
    local matches = 0
    for _, sandbox in ipairs(listing and listing.sandboxes or {}) do
      if counts[sandbox.state] then
        counts[sandbox.state] = counts[sandbox.state] + 1
      end
      if sandbox.inspectSession and sandbox.inspectSession == self.options.session_id then
        matches = matches + 1
      end
    end
    local function action(id, label, count)
      return { id = id, title = label .. " (" .. (listing and count or "?") .. ")", disabled = count == 0 }
    end
    local items = {
      { id = "launch", title = "Launch a sandbox" },
      action("start", "Start a stopped sandbox", counts.stopped),
      action("stop", "Stop a running sandbox", counts.running),
    }
    if matches == 1 then
      items[#items + 1] = { id = "inspect", title = "Inspect this sandbox" }
    end
    ui.worker, ui.sandbox, ui.status, ui.offset = nil, nil, status or reason, 0
    show_menu(ui, "Manage sandboxes", items)
  end

  local function advance(self, value, reason)
    local ui = self.cache
    while ui.worker do
      local ok, next_step, notice = coroutine.resume(ui.worker, value, reason)
      if not ok then
        home(self, tostring(next_step))
        return
      end
      if coroutine.status(ui.worker) == "dead" then
        local message = notice
        if not message and next_step and next_step.rex_session then
          message = next_step.name and ("Sandbox ready · " .. next_step.name) or "Sandbox ready"
        end
        home(self, message)
        return
      end
      local args = next_step.args
      if next_step.kind == "pick" then
        show_menu(ui, args[1].title, args[1].items, args[1].placeholder)
        return
      elseif next_step.kind == "input" then
        ui.view, ui.heading, ui.placeholder = "input", args[1].title, args[1].placeholder
        ui.confirm = args[1].confirm
        ui.field = rex.tui.field({ text = args[1].value or "" })
        return
      elseif next_step.kind == "call" then
        value, reason = rex.call(args[1], args[2])
      elseif next_step.kind == "exec" then
        local endpoint, context = connection(self)
        if endpoint then
          ui.view, ui.status = "waiting", "Running " .. args[1][2] .. "…"
          self:redraw()
          value, reason = exec(args[1], endpoint, args[2])
          ui.status = nil
        else
          value, reason = nil, context
        end
      end
    end
  end

  local function inspect(self)
    local ui = self.cache
    ui.view, ui.heading, ui.field, ui.offset = "inspect", "Sandbox access", nil, 0
    local endpoint, reason = connection(self)
    if not endpoint then
      ui.sandbox, ui.status = nil, reason
      return
    end
    ui.sandbox, ui.status =
      exec({ launcher, "rex-preview", "--json", "--session=" .. self.options.session_id }, endpoint, 25)
  end

  local function visible_items(ui)
    local query = ui.field and ui.field.text:lower() or ""
    if query == "" then
      return ui.items
    end
    local matches = {}
    for _, item in ipairs(ui.items) do
      if ((item.title .. " " .. (item.subtitle or "")):lower():find(query, 1, true)) or item.id == "__back" then
        matches[#matches + 1] = item
      end
    end
    return matches
  end

  local function wrap(text, wide, rows, words)
    local line, columns = {}, 0
    local function flush()
      rows[#rows + 1] = table.concat(line)
      line, columns = {}, 0
    end
    for token in clean(text):gmatch(words and "%S+" or ".+") do
      if words and columns > 0 then
        if columns + 1 + rex.text.width(token) > wide then
          flush()
        else
          line[#line + 1] = " "
          columns = columns + 1
        end
      end
      for character in token:gmatch("[^\128-\191][\128-\191]*") do
        local width = rex.text.width(character)
        if columns > 0 and columns + width > wide then
          flush()
        end
        line[#line + 1] = character
        columns = columns + width
      end
    end
    flush()
  end

  local function footer(frame, ui, selected, scrollable)
    if frame.height < 4 or ui.view == "waiting" then
      return frame.height
    end
    local hints = {}
    local x, row = 3, 1
    local function hint(key, label)
      local size = rex.text.width(key) + 1 + rex.text.width(label)
      if x + size - 1 > frame.width and x > 3 and frame.height >= 9 and row < 3 then
        x, row = 3, row + 1
      end
      if x + size - 1 <= frame.width then
        hints[#hints + 1] = { x = x, row = row, key = key, label = label }
        x = x + size + 3
      end
    end

    local home_menu = ui.view == "menu" and not ui.worker
    if ui.view == "menu" then
      hint("↑↓", "move")
      if selected and not selected.disabled then
        local verb = home_menu and "open" or "choose"
        if selected.id == "__back" then
          verb = "back"
        elseif (selected.id == "launch" or selected.id == "stop") and selected.detail then
          verb = selected.id
        elseif selected.value and toggles[selected.id] then
          verb = "toggle"
        end
        hint("enter", verb)
      end
      if ui.field then
        hint("type", "to filter")
      end
    elseif ui.view == "input" then
      hint("enter", (ui.confirm or "confirm"):lower())
    elseif scrollable then
      hint("↑↓", "scroll")
    end
    if home_menu or ui.view == "inspect" or (ui.view == "menu" and ui.field) then
      hint("ctrl+r", "refresh")
    end
    hint("esc", home_menu and "close" or ui.view == "input" and "cancel" or "back")
    hint("ctrl+q", "close")

    local first = frame.height - row + 1
    for _, pair in ipairs(hints) do
      frame:print(pair.x, first + pair.row - 1, shortcut_key(pair.key), shortcut_action(" " .. pair.label))
    end
    if first >= 12 and frame.width > 4 then
      frame:print(3, first - 1, divider(string.rep("─", frame.width - 4)))
      return first - 1
    end
    return first
  end

  local function draw(self, frame)
    local ui = self.cache
    local blank = string.rep(" ", frame.width)
    for row = 1, frame.height do
      frame:print(1, row, blank)
    end
    local wide = math.max(1, frame.width)
    local headings = {}
    wrap(ui.heading or "Agent Sandbox", math.max(1, wide - 4), headings)
    local count = math.min(#headings, math.max(1, math.floor(frame.height / 4)))
    for row = 1, count do
      frame:print(3, row, title(headings[row]))
    end
    local cursor = count + 2
    if frame.height >= 10 and wide > 4 then
      frame:print(3, count + 1, divider(string.rep("─", wide - 4)))
      cursor = cursor + 1
    end
    if ui.field and cursor < frame.height then
      local _, body = frame:cut_top(cursor - 1)
      body:field(ui.field)
      cursor = cursor + 1
    end
    if ui.view == "menu" then
      local items = visible_items(ui)
      local selected = items[ui.index]
      local value_column, project_column = 1, 1
      local function project_field(item)
        return wide < 50 and (item.id == "program" or item.id == "checkout" or item.id == "name")
      end
      for _, item in ipairs(items) do
        if item.value then
          local col = rex.text.width(item.title) + 5
          if project_field(item) then
            project_column = math.max(project_column, col)
          else
            value_column = math.max(value_column, col)
          end
        end
      end
      local function column(item)
        if project_field(item) then
          return project_column
        end
        if wide - value_column < 10 then
          return rex.text.width(item.title) + 4
        end
        return value_column
      end
      local detail = {}
      local detail_width = math.max(1, wide - 4)
      if
        selected
        and selected.value
        and rex.text.width(selected.value) > wide - column(selected)
        and not selected.detail
      then
        wrap(selected.value, detail_width, detail)
      end
      if selected then
        for _, line in ipairs({ selected.subtitle or "", selected.detail or "" }) do
          if line ~= "" then
            wrap(line, detail_width, detail, selected.id == "stop")
          end
        end
      end
      if ui.status then
        wrap(ui.status, detail_width, detail, true)
      end
      local bottom = footer(frame, ui, selected)
      local available = math.max(0, bottom - cursor)
      local menu_rows = math.min(#items, math.max(1, available - math.min(#detail, 5)))
      local first = math.max(1, ui.index - menu_rows + 1)
      local spacious = available >= #items + 7
      for i = first, math.min(#items, first + menu_rows - 1) do
        if cursor >= bottom then
          break
        end
        local item = items[i]
        local launch = item.id == "launch" and item.detail
        local stop = item.id == "stop" and item.detail
        if
          spacious
          and i > 1
          and (
            items[i - 1].id == "__back"
            or launch
            or stop
            or (item.value and (item.id == "nested" or item.id == "git"))
          )
        then
          cursor = cursor + 1
        end
        local focused = i == ui.index
        local label = clean(item.title)
        if item.disabled then
          frame:print(3, cursor, muted(label))
        elseif focused then
          local style = launch and selected_launch or stop and selected_stop or selected_row
          frame:print(1, cursor, selected_row(blank))
          frame:print(1, cursor, marker("› "), style(label))
        elseif launch or stop then
          frame:print(3, cursor, (launch and positive or warning)(label))
        elseif item.id == "__back" then
          frame:print(3, cursor, action(label))
        else
          frame:print(3, cursor, label)
        end
        local value = item.value
        local col = column(item)
        if value and value ~= "" and wide > col then
          local lines = {}
          wrap(value, wide - col, lines)
          local style = value_style
          if focused then
            style = selected_value
          elseif toggles[item.id] then
            style = value == "Disabled" and action or positive
          elseif item.id == "login_file" and value == "Required" then
            style = warning
          elseif
            (item.id == "checkout" and value == "None")
            or (item.id == "git" and value == "Unset")
            or (item.id == "sharing" and value == "Default")
          then
            style = action
          end
          frame:print(col, cursor, style(lines[1] .. (#lines > 1 and "…" or "")))
        end
        cursor = cursor + 1
      end
      if spacious and cursor + #detail < bottom then
        cursor = cursor + 1
      end
      for _, line in ipairs(detail) do
        if cursor >= bottom then
          break
        end
        frame:print(3, cursor, action(line))
        cursor = cursor + 1
      end
    else
      local rows = {}
      if ui.status then
        wrap(ui.status, wide, rows)
      end
      if ui.view == "input" and ui.placeholder then
        wrap(ui.placeholder, wide, rows)
      end
      local sandbox = ui.sandbox
      if ui.view == "inspect" and sandbox then
        wrap(sandbox.name .. " · " .. sandbox.state, wide, rows)
        wrap(sandbox.auto_remove and "Stopping deletes guest files" or "Stopping keeps guest files", wide, rows)
        wrap("Login sharing: " .. sandbox.login, wide, rows)
        wrap(#sandbox.mounts == 0 and "No configured mounts" or "Configured mounts", wide, rows)
        for _, mount in ipairs(sandbox.mounts) do
          wrap(mount.mode .. " " .. mount.target, wide, rows)
          wrap("  From " .. mount.source, wide, rows)
        end
      end
      local bottom = footer(frame, ui, nil, #rows > frame.height - cursor - (frame.height >= 12 and 1 or 0))
      local visible = math.max(0, bottom - cursor)
      ui.max_offset = math.max(0, #rows - visible)
      ui.offset = math.min(ui.offset or 0, ui.max_offset)
      for index = 1, math.min(visible, #rows - ui.offset) do
        frame:print(1, cursor + index - 1, rows[ui.offset + index])
      end
    end
  end

  local function open_screen(self, screen)
    local ui = self.cache
    if screen == "inspect" then
      inspect(self)
    elseif flows[screen] then
      local endpoint, context = connection(self)
      if endpoint then
        ui.worker = coroutine.create(flows[screen])
        advance(self, {
          session_id = self.options.session_id,
          block_id = self.options.origin,
        }, context)
      else
        home(self, context)
      end
    end
  end

  local function interact(self, operation, ...)
    local ui = self.cache
    ui.busy = true
    local ok, closed = pcall(operation, self, ...)
    ui.busy = false
    if not ok then
      home(self, "Agent Sandbox could not complete the action. Check its status before retrying.")
    end
    if not ok or not closed then
      self:redraw()
    end
  end

  local function handle_key(self, event)
    local ui, k = self.cache, event.key
    if k == "escape" then
      k = "esc"
    end
    if k == "ctrl+q" or (k == "esc" and ui.view == "menu" and not ui.worker) then
      if rex.call("block.close", { session_id = self.options.session_id, block_id = self.id }) then
        return true
      end
      ui.status = "Could not close Agent Sandbox. Try again."
    elseif ui.view == "inspect" then
      if k == "esc" then
        home(self)
      elseif k == "ctrl+r" or k == "r" then
        inspect(self)
      elseif k == "up" or k == "down" then
        ui.offset = math.max(0, math.min(ui.max_offset or 0, ui.offset + (k == "down" and 1 or -1)))
      end
    elseif k == "esc" and ui.worker then
      if ui.view == "menu" and ui.items[1] and ui.items[1].id == "__back" then
        advance(self, "__back")
      else
        advance(self, nil, "cancelled")
      end
    elseif ui.view == "input" then
      if k == "enter" then
        advance(self, ui.field.text)
      else
        ui.field:key(event)
      end
    elseif ui.view == "menu" then
      local items = visible_items(ui)
      if k == "up" or k == "down" then
        local step = k == "down" and 1 or -1
        local index = ui.index + step
        while items[index] and items[index].disabled do
          index = index + step
        end
        if items[index] then
          ui.index = index
        end
      elseif k == "ctrl+r" then
        if not ui.worker then
          home(self)
        elseif ui.field then
          advance(self, "refresh")
        end
      elseif k == "enter" and items[ui.index] and not items[ui.index].disabled then
        local choice = items[ui.index].id
        if ui.worker then
          advance(self, choice)
        else
          open_screen(self, choice)
        end
      elseif ui.field then
        local previous = ui.field.text
        ui.field:key(event)
        if ui.field.text ~= previous then
          ui.index = 1
        end
      end
    end
  end

  local function key(self, event)
    if self.cache.busy then
      return
    end
    interact(self, handle_key, event)
    return true
  end

  rex.block_type({
    name = flavor,
    title = "Agent Sandbox",
    description = "Manage Agent Sandbox (build " .. build .. ")",
    options = { session_id = "string", origin = "string?" },
    create = function(self)
      home(self, nil, self.options.origin)
    end,
    draw = draw,
    key = key,
    methods = {
      open_screen = {
        description = "Open an Agent Sandbox screen.",
        args = { screen = "string" },
        run = function(self, args)
          if self.cache.busy or self.cache.worker then
            error("Finish or cancel the current prompt first.", 0)
          end
          interact(self, open_screen, args.screen)
          return {}
        end,
      },
    },
  })
end

local launcher, workflows, build = ...
if build == nil then
  local settings = rex.settings
  launcher, workflows, build = settings.launcher, require("agent_sandbox.workflows"), settings.version
end
setup(launcher, workflows, build)
