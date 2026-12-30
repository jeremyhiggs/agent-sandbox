local terminal = "com.superlogical.terminal"
local back = "__back"

local function focused_directory(ctx, server, call)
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
  if not block_id then
    return nil
  end
  local target = { session_id = ctx.session_id, block_id = block_id }
  local description = call("session.describe_block", target)
  local block = description and description.block
  if not block or block.host_id ~= server.host_id or block.creator_name ~= terminal then
    return nil
  end
  target.args = {}
  local process = call(terminal .. ".process", target)
  return process and process.foreground and process.foreground.cwd
end

return function(launcher, api)
  local home = os.getenv("HOME")

  local function answer(value, reason, detail)
    if value == nil and reason and reason ~= "cancelled" then
      error(detail or reason, 0)
    end
    return value
  end

  local function request(argv, env, timeout, optional)
    local result, reason = api.exec(argv, env, timeout)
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

  local function launch_context(path, env)
    local context_args = { launcher, "palette-context", "--json" }
    if path then
      context_args[#context_args + 1] = "--mount-git=" .. path
    end
    return request(context_args, env, 10)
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

  local function choose_checkout(context, state, env)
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
      local listing = request(argv, env, 30, true)
      if listing then
        state.root, state.listing = root, listing
      else
        checkout_error = "Project discovery failed — retry or choose a path"
      end
    end

    while true do
      local items = {}
      if state.selected then
        items[#items + 1] = { id = "clear", title = "Clear selected checkout" }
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
        items[#items + 1] = { id = "load", title = "Load projects…" }
      end
      local choice = pick(
        checkout_error or (state.listing and "Choose project" or "Choose another checkout"),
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
      elseif choice == "clear" then
        return nil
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
          local selected = launch_context(path, env)
          if type(selected.checkout) ~= "string" or (choice ~= "path" and selected.checkout ~= path) then
            checkout_error = "Checkout unavailable — choose another or refresh"
          else
            return selected.checkout ~= current and selected or nil
          end
        end
      end
    end
  end

  local function launch(ctx, server, env)
    local initial = launch_context(focused_directory(ctx, server, api.call), env)
    local state = {}
    local current = type(initial.checkout) == "string" and initial or nil
    local program, program_title, custom_name, login, login_file, prompt, previous_program
    local nested = false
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
        if login == "share" then
          argv[#argv + 1] = "--use-host-login"
          if login_file then
            argv[#argv + 1] = "--login-file=" .. login_file
          end
        end
        if prompt then
          argv[#argv + 1] = "--prompt=" .. prompt
        end
      end
      local result = request(argv, env, 300)
      return result
    end
    while true do
      if not program then
        program = pick("Launch Agent Sandbox: Program", initial.programs, "Back")
        if not program then
          return
        end
        if program == back then
          return
        end
        if program ~= previous_program then
          login, login_file = nil, nil
          previous_program = program
        end
        for _, item in ipairs(initial.programs) do
          if item.id == program then
            program_title = item.title
            break
          end
        end
      end
      local auth = program ~= "shell" and login == "share" and "Using host login" or nil
      local items = {
        {
          id = "private",
          title = "Launch without checkout",
          subtitle = name_for(initial),
          detail = auth,
        },
      }
      local function checkout_row(id, title, checkout)
        if checkout then
          items[#items + 1] = {
            id = id,
            title = title,
            subtitle = "Read/write: "
              .. (checkout.checkout:match("([^/]+)$") or checkout.checkout)
              .. " — "
              .. checkout.checkout,
            detail = auth,
          }
        end
      end
      checkout_row("current", "Launch with current checkout", current)
      checkout_row("selected", "Launch with selected checkout", state.selected)
      items[#items + 1] =
        { id = "checkout", title = "Choose another checkout…", subtitle = state.selected and state.selected.checkout }
      items[#items + 1] = {
        id = "name",
        title = "Sandbox name…",
        subtitle = custom_name or (state.selected and "Automatic: based on checkout" or initial.name),
      }
      items[#items + 1] = {
        id = "nested",
        title = nested and "Disable nested containers" or "Enable nested containers",
        subtitle = nested and "Allow container builds inside this sandbox" or "Off by default",
      }
      if program ~= "shell" then
        items[#items + 1] = {
          id = "login",
          title = login == "share" and "Disable host login in agent" or "Enable host login in agent",
          subtitle = login == "share" and "Sign in inside sandbox instead" or "Use existing host login",
        }
        if login == "share" and needs_login_file() then
          items[#items + 1] = {
            id = "login_file",
            title = "Choose host login file…",
            subtitle = login_file and "File selected" or "Required before launch",
          }
        end
        items[#items + 1] = {
          id = "prompt",
          title = "Initial prompt…",
          subtitle = prompt or "None",
        }
      end
      local choice = pick("Launch " .. program_title, items, "Back")
      if not choice then
        return
      end
      if choice == back then
        program = nil
      elseif choice == "private" or choice == "current" or choice == "selected" then
        if login ~= "share" or not needs_login_file() or login_file or choose_login_file("Launch") then
          return launch(choice == "current" and current or choice == "selected" and state.selected or nil)
        end
      elseif choice == "checkout" then
        state.selected = choose_checkout(initial, state, env)
      elseif choice == "name" then
        local value = answer(api.input({ title = "Sandbox name", value = name_for(state.selected), confirm = "Save" }))
        if value then
          local trimmed = value:match("^%s*(.-)%s*$")
          custom_name = trimmed ~= "" and trimmed or nil
        end
      elseif choice == "nested" then
        nested = not nested
      elseif choice == "login" then
        if login == "share" then
          login, login_file = nil, nil
        else
          login = "share"
        end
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
    return function(_ctx, _server, env)
      local listing = request({ launcher, "palette-sandboxes", "--rex", "--json" }, env, 60)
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
          local result = request(argv, env, 300)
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
