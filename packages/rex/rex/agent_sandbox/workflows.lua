local terminal = "com.superlogical.terminal"
local back = "__back"

local function session_terminals(ctx, server, call)
  if not ctx.session_id then
    return nil
  end
  local block_id = ctx.block_id
  if not block_id then
    local session = call("session.view", { session_id = ctx.session_id })
    for _, window in ipairs(session and session.windows or {}) do
      if window.window_id == session.active_window_id then
        block_id = window.focused_block_id
        break
      end
    end
  end
  local listed = call("session.list_blocks", { session_id = ctx.session_id })
  local origin, others = nil, {}
  for _, block in ipairs(listed and listed.blocks or {}) do
    if block.host_id == server.host_id and block.creator_name == terminal then
      local target = { session_id = ctx.session_id, block_id = block.block_id, args = {} }
      if block.block_id == block_id then
        origin = target
      else
        others[#others + 1] = target
      end
    end
  end
  return origin, others
end

local function session_program(origin, others, titles, call)
  local aliases = { ["claude-code"] = "claude", antigravity = "agy" }
  local program
  local function read_status(target)
    local status = call(terminal .. ".program_status", target)
    for _, record in ipairs(status and status.records or {}) do
      local app = (record.effective_app or record.app or ""):lower()
      local id = aliases[app] or app
      if titles[id] and id ~= "shell" then
        if program and program ~= id then
          program = "shell"
          return
        end
        program = id
      end
    end
  end
  if origin then
    read_status(origin)
  end
  if not program then
    for _, target in ipairs(others or {}) do
      read_status(target)
    end
  end
  return program or "shell"
end

return function(launcher, api)
  local home = os.getenv("HOME")

  local function answer(value, reason, detail)
    if value == nil and reason and reason ~= "cancelled" then
      error(detail or reason, 0)
    end
    return value
  end

  local function request(argv, timeout, optional)
    local result, reason = api.exec(argv, timeout)
    if not result and not optional then
      error(reason, 0)
    end
    return result
  end

  local function pick(title, items, back_title, placeholder)
    local choices = {}
    if back_title then
      choices[1] = { id = back, title = back_title }
    end
    for _, item in ipairs(items) do
      choices[#choices + 1] = item
    end
    return answer(api.pick({ title = title, placeholder = placeholder, items = choices }))
  end

  local function launch_context(path, pid)
    local context_args = { launcher, "palette-context", "--json" }
    if path and path ~= "" then
      context_args[#context_args + 1] = "--mount-git=" .. path
    elseif pid then
      context_args[#context_args + 1] = "--rex-pid=" .. tostring(pid)
    end
    return request(context_args, 10)
  end

  local function enter_path(title, confirm, value)
    local path =
      answer(api.input({ title = title, placeholder = "~/path/to/folder", confirm = confirm, value = value }))
    if path == nil then
      return nil
    end
    if path == "~" then
      return home
    end
    if path:sub(1, 2) == "~/" then
      return home .. path:sub(2)
    end
    if path:sub(1, 1) == "/" then
      return path
    end
    error("Enter an absolute folder path or a path beginning with ~/.", 0)
  end

  local function choose_checkout(context, state)
    local current = type(context.checkout) == "string" and context.checkout or nil
    local checkout_error
    local function load_projects(refresh, root)
      local argv = { launcher, "palette-checkouts", "--json" }
      if root then
        argv[#argv + 1] = "--project-root=" .. root
      end
      if refresh then
        argv[#argv + 1] = "--refresh"
      end
      local listing = request(argv, 30, true)
      if listing then
        state.root, state.listing = root, listing
      else
        checkout_error = "Project discovery failed — retry or choose a path"
      end
    end

    while true do
      local items = { { id = "none", title = "None" } }
      if current then
        items[#items + 1] = { id = "current", title = "Current checkout", subtitle = "Read/write: " .. current }
      end
      items[#items + 1] = { id = "path", title = "Enter checkout path…" }
      if state.listing then
        items[#items + 1] = { id = "root", title = "Change search folder…", subtitle = state.listing.root }
        items[#items + 1] = { id = "refresh", title = "Refresh projects" }
        for _, checkout in ipairs(state.listing.checkouts) do
          -- Save a row for Back. Type a path for projects beyond the 2,000-row limit.
          if #items >= 1998 then
            break
          end
          if checkout.path ~= current and not (state.selected and checkout.path == state.selected.checkout) then
            items[#items + 1] = { id = checkout.path, title = checkout.title }
          end
        end
      else
        items[#items + 1] = { id = "load", title = "Choose another checkout…" }
      end
      local choice = pick(
        checkout_error or (state.listing and "Choose project" or "Checkout"),
        items,
        "Back",
        state.listing and "Filter projects" or nil
      )
      checkout_error = nil
      if not choice then
        return state.selected
      elseif choice == back then
        if not state.listing then
          return state.selected
        end
        state.listing = nil
      elseif choice == "none" then
        return nil
      elseif choice == "current" then
        return context
      elseif choice == "load" or choice == "refresh" then
        load_projects(choice == "refresh", state.root)
      elseif choice == "root" then
        local root = enter_path("Search folder on the Rex host", "Find checkouts", state.root)
        if root then
          load_projects(false, root)
        end
      else
        local path = choice
        if choice == "path" then
          path = enter_path(
            "Git checkout path on the Rex host",
            "Share checkout",
            state.selected and state.selected.checkout
          )
        end
        if path then
          local selected = launch_context(path)
          if type(selected.checkout) ~= "string" or (choice ~= "path" and selected.checkout ~= path) then
            checkout_error = "Checkout unavailable — choose another or refresh"
          else
            return selected.checkout == current and context or selected
          end
        end
      end
    end
  end

  local function launch(ctx, server)
    local origin, others = session_terminals(ctx, server, api.call)
    local process = origin and api.call(terminal .. ".process", origin)
    local pane = process and not process.last_exit and process.foreground or {}
    local initial = launch_context(pane.cwd, pane.pid)
    local state = { selected = type(initial.checkout) == "string" and initial or nil }
    local titles = {}
    for _, item in ipairs(initial.programs) do
      titles[item.id] = item.title
    end
    local program = session_program(origin, others, titles, api.call)
    local login = program ~= "shell"
    local custom_name, login_file, prompt
    local nested = false
    local options, ports, volumes, command = {}, {}, {}, {}
    local defaults = initial.defaults
    local function edit(title, value, hint)
      local text = answer(api.input({ title = title, value = value, placeholder = hint, confirm = "Save" }))
      if text == nil then
        return value
      end
      return text:match("%S") and text or nil
    end

    local function edit_list(title, values, hint)
      while true do
        local rows = {}
        for i, value in ipairs(values) do
          rows[i] = { id = tostring(i), title = tostring(i), value = value }
        end
        rows[#rows + 1] = { id = "add", title = "Add entry…", detail = hint }
        local id = pick(title, rows, "Back")
        if not id or id == back then
          return
        end
        local index = tonumber(id) or #values + 1
        local value = edit(title, values[index], hint .. " · Clear to remove")
        if value then
          values[index] = value
        elseif values == command and index == 1 then
          command = {}
          return
        elseif values[index] then
          table.remove(values, index)
        end
      end
    end

    local function git_identity()
      local git = state.selected and state.selected.git or {}
      while true do
        local function field(key, label, suffix)
          local author = options[key] or git["GIT_AUTHOR_" .. suffix] or "Unset"
          local committer = options[key] or git["GIT_COMMITTER_" .. suffix] or "Unset"
          return {
            id = key,
            title = label,
            value = author,
            detail = "Author: " .. author .. "   Committer: " .. committer,
          }
        end
        local id = pick("Git commit identity", {
          field("git-name", "Name", "NAME"),
          field("git-email", "Email", "EMAIL"),
        }, "Back")
        if not id or id == back then
          return
        end
        options[id] = edit(
          id == "git-name" and "Git name" or "Git email",
          options[id],
          "Sets both roles. Clear to use checkout settings."
        )
      end
    end

    local function resources()
      while true do
        local fields = {
          { id = "cpus", title = "CPUs", value = options.cpus or defaults.cpus },
          { id = "memory", title = "Memory", value = options.memory or defaults.memory },
          { id = "dns", title = "DNS", value = options.dns or defaults.dns },
          {
            id = "image",
            title = "Image",
            value = options.image or ("Default · " .. (program == "shell" and "base" or program)),
          },
          { id = "terminal", title = "Terminal name", value = options.terminal or program },
          {
            id = "exec",
            title = "Custom command",
            value = command[1] or "None",
            detail = "Replace the program. Add the executable, then one argument per entry.",
          },
          {
            id = "rm",
            title = "Delete on stop",
            value = options.rm and "Enabled" or "Disabled",
            detail = "Stopping deletes all guest files when enabled.",
          },
        }
        local id = pick("Resources and startup", fields, "Back")
        if not id or id == back then
          return
        end
        if id == "rm" then
          options.rm = not options.rm or nil
        elseif id == "exec" then
          edit_list("Custom command", command, "One literal argument")
        else
          for _, field in ipairs(fields) do
            if field.id == id then
              options[id] = edit(field.title, options[id], "Clear to restore the default")
            end
          end
        end
      end
    end

    local function sharing()
      while true do
        local rows = {
          {
            id = "home",
            title = "Host home",
            value = options.home or defaults.home,
            detail = "Source of skills and logins. Sets the guest home path.",
          },
          {
            id = "mount-skills",
            title = "Share skills",
            value = options["mount-skills"] and "Read-only" or "Disabled",
          },
          { id = "volume", title = "Directory mounts", value = tostring(#volumes) },
          { id = "publish", title = "TCP ports", value = tostring(#ports) },
        }
        if program ~= "codex" and not login then
          rows[#rows + 1] = {
            id = "mount-codex-auth",
            title = "Codex auth file",
            value = options["mount-codex-auth"] and "Read-only" or "Disabled",
          }
        end
        local id = pick("Sharing and ports", rows, "Back")
        if not id or id == back then
          return
        end
        if id == "volume" then
          edit_list("Directory mounts", volumes, "SOURCE:/guest/path:ro or :rw")
        elseif id == "publish" then
          edit_list("TCP ports", ports, "HOST_PORT:GUEST_PORT")
        elseif id == "home" then
          options.home = edit("Host home", options.home, "Absolute path. Clear for the host default.")
        else
          options[id] = not options[id] or nil
        end
      end
    end

    local function name_for(context)
      return custom_name or (context or initial).name
    end
    local function needs_login_file()
      return program == "claude" or program == "opencode"
    end
    local function choose_login_file(confirm)
      local title = program == "claude" and "Claude setup-token file" or "OpenCode credential export file"
      local path =
        answer(api.input({ title = title, placeholder = "Absolute file path", value = login_file, confirm = confirm }))
      if path == nil then
        return false
      end
      login_file = path:match("%S") and path:match("^%s*(.-)%s*$") or nil
      return login_file ~= nil
    end
    local function launch(context)
      local name = name_for(context)
      local argv = { launcher, "run", "--rex", "--json", "--name=" .. name }
      if not nested then
        argv[#argv + 1] = "--no-nested-containers"
      end
      if context then
        argv[#argv + 1] = "--mount-git=" .. context.checkout
      end
      if program ~= "shell" then
        argv[#argv + 1] = "--agent=" .. program
        if login then
          argv[#argv + 1] = "--use-host-login"
          if login_file then
            argv[#argv + 1] = "--login-file=" .. login_file
          end
        end
        if prompt and #command == 0 then
          argv[#argv + 1] = "--prompt=" .. prompt
        end
      end
      for key, value in pairs(options) do
        argv[#argv + 1] = "--" .. key .. (value == true and "" or "=" .. value)
      end
      for _, port in ipairs(ports) do
        argv[#argv + 1] = "--publish=" .. port
      end
      for _, volume in ipairs(volumes) do
        argv[#argv + 1] = "--volume=" .. volume
      end
      if #command > 0 then
        argv[#argv + 1] = "--exec"
        for _, arg in ipairs(command) do
          argv[#argv + 1] = arg
        end
      end
      return request(argv, 300)
    end
    while true do
      local path = state.selected and state.selected.checkout
      local access = path and ("Read/write: " .. path) or nil
      local items = {
        { id = "program", title = "Program", value = titles[program] },
        {
          id = "checkout",
          title = "Checkout",
          value = path and ("RW · " .. (path:match("([^/]+)$") or path)) or "None",
          detail = access,
        },
        { id = "name", title = "Sandbox name", value = name_for(state.selected) },
        { id = "nested", title = "Nested containers", value = nested and "Enabled" or "Disabled" },
      }
      if program ~= "shell" then
        items[#items + 1] = {
          id = "login",
          title = "Host login in agent",
          value = login and "Enabled" or "Disabled",
        }
        if login and needs_login_file() then
          items[#items + 1] = {
            id = "login_file",
            title = "Host login file",
            value = login_file and "Selected" or "Required",
          }
        end
        if #command == 0 then
          items[#items + 1] = { id = "prompt", title = "Initial prompt", value = prompt or "" }
        end
      end
      items[#items + 1] = {
        id = "git",
        title = "Git commit identity",
        value = (options["git-name"] or options["git-email"]) and "Custom" or path and "Checkout" or "Unset",
      }
      items[#items + 1] = {
        id = "resources",
        title = "Resources and startup",
        value = (options.cpus or defaults.cpus) .. " CPUs · " .. (options.memory or defaults.memory),
      }
      items[#items + 1] = {
        id = "sharing",
        title = "Sharing and ports",
        value = (
          #volumes + #ports == 0
          and not options["mount-skills"]
          and not options["mount-codex-auth"]
          and not options.home
        )
            and "Default"
          or "Custom",
      }
      local summary = {}
      if access then
        summary[#summary + 1] = access
      end
      if options.rm then
        summary[#summary + 1] = "Stopping deletes guest files"
      end
      if command[1] then
        summary[#summary + 1] = "Run " .. command[1]
      end
      if options["mount-skills"] then
        summary[#summary + 1] = "Read-only host skills"
      end
      if options["mount-codex-auth"] then
        summary[#summary + 1] = "Read-only host Codex login"
      end
      items[#items + 1] = { id = "launch", title = "Launch sandbox", detail = table.concat(summary, " · ") }
      local choice = pick("Launch sandbox", items, "Back")
      if not choice or choice == back then
        return
      elseif choice == "program" then
        local selected = pick("Program", initial.programs, "Back")
        if selected and selected ~= back and selected ~= program then
          program, login = selected, selected ~= "shell"
          login_file, prompt, command = nil, nil, {}
          options["mount-codex-auth"] = nil
        end
      elseif choice == "launch" then
        if not login or not needs_login_file() or login_file or choose_login_file("Launch") then
          return launch(state.selected)
        end
      elseif choice == "checkout" then
        state.selected = choose_checkout(initial, state)
        state.listing = nil
      elseif choice == "git" then
        git_identity()
      elseif choice == "resources" then
        resources()
      elseif choice == "sharing" then
        sharing()
      elseif choice == "name" then
        local value = answer(api.input({ title = "Sandbox name", value = name_for(state.selected), confirm = "Save" }))
        if value then
          local trimmed = value:match("^%s*(.-)%s*$")
          custom_name = trimmed ~= "" and trimmed or nil
        end
      elseif choice == "nested" then
        nested = not nested
      elseif choice == "login" then
        login, login_file = not login, nil
        options["mount-codex-auth"] = nil
      elseif choice == "login_file" then
        choose_login_file("Save")
      elseif choice == "prompt" then
        local value = answer(api.input({ title = "Initial prompt (optional)", value = prompt, confirm = "Save" }))
        if value then
          prompt = value:match("%S") and value or nil
        end
      end
    end
  end

  local function lifecycle(verb, title, state)
    return function()
      local listing = request({ launcher, "palette-sandboxes", "--rex", "--json" }, 60)
      local items = {}
      for _, item in ipairs(listing.sandboxes or {}) do
        if item.state == state then
          items[#items + 1] = { id = item.name, title = item.name }
        end
      end
      while true do
        local caption = #items == 0 and ("No " .. state .. " Rex sandboxes") or title .. " Agent Sandbox"
        local name = pick(caption, items, "Back")
        if name == back then
          return
        elseif name == nil then
          return
        end
        local argv = { launcher, verb, "--json", "--name=" .. name }
        local confirmed = true
        if verb == "stop" then
          local choice = pick("Stop " .. name .. "?", {
            { id = "cancel", title = "Cancel" },
            {
              id = "stop",
              title = "Stop sandbox",
              detail = "All guest processes end. Sandboxes created with --rm lose their guest files.",
            },
          }, "Back")
          if choice == back then
            confirmed = false
          elseif choice ~= "stop" then
            return
          end
        else
          argv[#argv + 1] = "--detach"
        end
        if confirmed then
          local completed = verb == "start" and "Started sandbox " or "Stopped sandbox "
          local result = request(argv, 300)
          return result, completed .. name
        end
      end
    end
  end

  return {
    launch = launch,
    start = lifecycle("start", "Start", "stopped"),
    stop = lifecycle("stop", "Stop", "running"),
  }
end
