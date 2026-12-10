local terminal = "com.superlogical.terminal"
local back = "__back"

local function focused_directory(ctx, server)
  if not ctx.session_id then
    return nil
  end
  local block_id = ctx.block_id
  if not block_id then
    local session = rex.session.view({ session_id = ctx.session_id })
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
  local description = rex.call("session.describe_block", target)
  local block = description and description.block
  if not block or block.host_id ~= server.host_id or block.creator_name ~= terminal then
    return nil
  end
  target.args = {}
  local process = rex.call(terminal .. ".process", target)
  return process and process.foreground and process.foreground.cwd
end

local function answer(value, reason, detail)
  if value == nil and reason ~= "cancelled" then
    error(detail or reason or "Rex could not show the sandbox prompt.", 0)
  end
  return value
end

local function request(argv, env, timeout)
  local result, err = rex.exec(argv, { env = env, timeout = timeout })
  if not result then
    error(err or "Could not run agent-sandbox.", 0)
  end
  if result.timed_out then
    error("Agent Sandbox timed out. Check sandbox status before retrying.", 0)
  end
  local reply = rex.json.decode(result.stdout)
  if result.ok and reply and reply.ok then
    return reply.data
  end
  if reply and reply.error then
    error(reply.error.message, 0)
  end
  error(result.stderr ~= "" and result.stderr or "Agent Sandbox returned an invalid response.", 0)
end

return function(launcher, rex_cli)
  local home = os.getenv("HOME")
  launcher = launcher or home .. "/.local/bin/agent-sandbox"
  rex_cli = rex_cli or "rex"

  local function pick(title, items, back_title, placeholder)
    local choices = {}
    if back_title then
      choices[1] = { id = back, title = back_title }
    end
    for _, item in ipairs(items) do
      choices[#choices + 1] = item
    end
    return answer(rex.ui.pick({ title = title, placeholder = placeholder, items = choices }))
  end

  local function back_to_palette(ctx, env)
    if not ctx.client_id then
      return
    end
    -- Wait for the native picker to close before opening the next one.
    local child, err = rex.exec.start({
      rex_cli,
      "--autostart=false",
      "-S",
      env.REX_SERVER,
      "-C",
      ctx.client_id,
      "do",
      "-e",
      'rex.sleep(0.25); return rex.call("client.perform", {client_id=rex.client_id, action="client.palette.toggle"})',
    }, { env = env, detach = true, stdout = false, stderr = false, timeout = 10 })
    if not child then
      error(err or "Could not reopen the Rex command palette.", 0)
    end
  end

  local function register(name, title, description, action)
    rex.action({
      name = "agent_sandbox_" .. name,
      title = title .. " Agent Sandbox…",
      category = "Agent Sandbox",
      description = description,
      keywords = "container guest codex claude opencode",
      run = function(ctx)
        local env = {
          PATH = (os.getenv("PATH") or "/usr/bin:/bin")
            .. ":/opt/homebrew/bin:/usr/local/bin:"
            .. home
            .. "/.local/bin",
        }
        local server, endpoint
        if ctx.server then
          -- Only the local host can run Agent Sandbox. Never use a remote checkout
          -- or the remote server's Unix socket when viewing a remote session.
          local identity, err = rex.exec({ rex_cli, "--autostart=false", "whoami", "--json" }, {
            env = { PATH = env.PATH, REX_SERVER = false },
            timeout = 5,
          })
          if not identity or not identity.ok then
            error(err or "Could not identify the local Rex server.", 0)
          end
          server = rex.json.decode(identity.stdout)
          endpoint = server and server.endpoint
        else
          local err
          server, err = rex.call("server.status", {})
          if not server then
            error(err, 0)
          end
          for _, listener in ipairs(server.listeners or {}) do
            if listener.transport == "unix" then
              endpoint = listener.endpoint
              break
            end
          end
        end
        if type(endpoint) ~= "string" or endpoint:sub(1, 7) ~= "unix://" then
          error("Agent Sandbox requires a local Rex Unix socket.", 0)
        end
        env.REX_SERVER = endpoint
        return action(ctx, server, env)
      end,
    })
  end

  local function complete(ctx, result, title, env)
    if ctx.client_id and (ctx.origin == "palette" or ctx.origin == "key") then
      local selected = rex.ui.pick({
        title = title,
        items = { { id = back, title = "Back to command palette" }, { id = "done", title = "Done" } },
      })
      if selected == back then
        back_to_palette(ctx, env)
      elseif result.rex_session then
        rex.client.queue("session.select", { session_id = result.rex_session })
      end
    end
    return result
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
      answer(rex.ui.input({ title = title, placeholder = "~/path/to/folder", confirm = confirm, value = value }))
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
    local function load_projects(refresh)
      local argv = { launcher, "palette-checkouts", "--json" }
      if state.root then
        argv[#argv + 1] = "--project-root=" .. state.root
      end
      if refresh then
        argv[#argv + 1] = "--refresh"
      end
      state.listing = request(argv, env, 30)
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
        return nil
      elseif choice == back then
        if state.listing then
          state.listing = nil
        else
          return nil
        end
      elseif choice == "clear" then
        return false
      elseif choice == "load" then
        load_projects(false)
      elseif choice == "refresh" then
        load_projects(true)
      elseif choice == "root" then
        local root = enter_path("Search folder on the Rex host", "Find checkouts", state.root)
        if root then
          state.root = root
          load_projects(false)
        end
      else
        local path = choice
        if choice == "path" then
          local previous = state.selected and state.selected.checkout
          path = enter_path(
            "Git checkout path on the Rex host",
            "Share checkout",
            type(previous) == "string" and previous or nil
          )
        end
        if path then
          local selected = launch_context(path, env)
          if type(selected.checkout) ~= "string" or (choice ~= "path" and selected.checkout ~= path) then
            checkout_error = "Checkout unavailable — choose another or refresh"
          else
            return selected.checkout ~= current and selected or false
          end
        end
      end
    end
  end

  register("launch", "Launch", "Launch a local sandbox in a new Rex session.", function(ctx, server, env)
    local initial = launch_context(not ctx.server and focused_directory(ctx, server) or nil, env)
    local state = {}
    local current = type(initial.checkout) == "string" and initial or nil
    local program, program_title, custom_name, login, login_file, prompt, previous_program
    local function name_for(context)
      return custom_name or (context or initial).name
    end
    local function needs_login_file()
      return program == "claude" or program == "opencode"
    end
    local function choose_login_file(confirm)
      local title = program == "claude" and "Claude setup-token file" or "OpenCode credential export file"
      local path = answer(
        rex.ui.input({ title = title, placeholder = "Absolute file path", value = login_file, confirm = confirm })
      )
      if path == nil then
        return false
      end
      login_file = path:match("%S") and path:match("^%s*(.-)%s*$") or nil
      return login_file ~= nil
    end
    local function launch(context)
      local name = name_for(context)
      local argv = { launcher, "run", "--rex", "--json", "--name=" .. name }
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
      if ctx.client_id and result.rex_session then
        rex.client.queue("session.select", { session_id = result.rex_session })
      end
      return result
    end
    while true do
      if not program then
        local items = {}
        for _, item in ipairs(initial.programs) do
          items[#items + 1] = { id = item.id, title = item.title }
        end
        program = pick("Launch Agent Sandbox: Program", items, ctx.client_id and "Back to command palette" or nil)
        if not program then
          return
        end
        if program == back then
          back_to_palette(ctx, env)
          return
        end
        if program ~= previous_program then
          login, login_file = program ~= "shell" and "share" or nil, nil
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
        local context = choose_checkout(initial, state, env)
        if context ~= nil then
          state.selected = context or nil
        end
      elseif choice == "name" then
        local value =
          answer(rex.ui.input({ title = "Sandbox name", value = name_for(state.selected), confirm = "Save" }))
        if value then
          local trimmed = value:match("^%s*(.-)%s*$")
          custom_name = trimmed ~= "" and trimmed or nil
        end
      elseif choice == "login" then
        if login == "share" then
          login, login_file = nil, nil
        else
          login = "share"
        end
      elseif choice == "login_file" then
        choose_login_file("Save")
      elseif choice == "prompt" then
        local value = answer(rex.ui.input({ title = "Initial prompt (optional)", value = prompt, confirm = "Save" }))
        if value then
          prompt = value:match("%S") and value or nil
        end
      end
    end
  end)

  local function lifecycle(verb, title, state)
    register(verb, title, title .. " an existing Rex sandbox.", function(ctx, _server, env)
      local listing = request({ launcher, "palette-sandboxes", "--rex", "--json" }, env, 60)
      local items = {}
      for _, item in ipairs(listing.sandboxes or {}) do
        if item.state == state then
          items[#items + 1] = { id = item.name, title = item.name }
        end
      end
      if #items == 0 and not ctx.client_id then
        error("No " .. state .. " Rex sandboxes.", 0)
      end
      while true do
        local caption = #items == 0 and ("No " .. state .. " Rex sandboxes") or title .. " Agent Sandbox"
        local name = pick(caption, items, ctx.client_id and "Back to command palette" or nil)
        if name == back then
          back_to_palette(ctx, env)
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
          return complete(ctx, request(argv, env, 300), completed .. name, env)
        end
      end
    end)
  end
  lifecycle("start", "Start", "stopped")
  lifecycle("stop", "Stop", "running")
end
