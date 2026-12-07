local terminal = "com.superlogical.terminal"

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

return function(launcher)
  local home = os.getenv("HOME")
  launcher = launcher or home .. "/.local/bin/agent-sandbox"

  local function register(name, title, description, action)
    rex.action({
      name = "agent_sandbox_" .. name,
      title = title .. " Agent Sandbox…",
      category = "Agent Sandbox",
      description = description,
      keywords = "container guest codex claude opencode",
      run = function(ctx)
        local server, err = rex.call("server.status", {})
        if not server then
          error(err, 0)
        end
        local endpoint
        for _, listener in ipairs(server.listeners or {}) do
          if listener.transport == "unix" then
            endpoint = listener.endpoint
            break
          end
        end
        if not endpoint then
          error("Agent Sandbox requires a local Rex Unix socket.", 0)
        end
        local env = {
          PATH = (os.getenv("PATH") or "/usr/bin:/bin")
            .. ":/opt/homebrew/bin:/usr/local/bin:"
            .. home
            .. "/.local/bin",
          REX_SERVER = endpoint,
        }
        return action(ctx, server, env)
      end,
    })
  end

  local function complete(ctx, result, title)
    if ctx.client_id and (ctx.origin == "palette" or ctx.origin == "key") then
      rex.ui.pick({ title = title, items = { { id = "done", title = "Done" } } })
      if result.rex_session then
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

  local function enter_path(title, confirm)
    local path = answer(rex.ui.input({ title = title, placeholder = "~/path/to/folder", confirm = confirm }))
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

  local function choose_checkout(context, env)
    local listing
    local current = type(context.checkout) == "string" and context.checkout or nil
    while true do
      local items = {}
      if current then
        items[#items + 1] = { id = "current", title = "Use current checkout", subtitle = current }
      end
      items[#items + 1] = { id = "path", title = "Enter checkout path…" }
      if listing then
        items[#items + 1] = { id = "root", title = "Change search folder…", subtitle = listing.root }
        for _, checkout in ipairs(listing.checkouts) do
          if checkout.path ~= current then
            items[#items + 1] = { id = checkout.path, title = checkout.title }
          end
        end
      else
        items[#items + 1] = { id = "load", title = "Load projects…" }
      end
      items[#items + 1] = { id = "private", title = "Launch without a checkout" }
      local choice = answer(rex.ui.pick({
        title = listing and "Choose project" or "Share a Git checkout with the sandbox?",
        placeholder = listing and "Filter projects" or nil,
        items = items,
      }))
      if not choice then
        return nil
      end
      if choice == "current" then
        return context
      end
      if choice == "private" then
        return current and launch_context(nil, env) or context
      end
      if choice == "load" then
        listing = request({ launcher, "palette-checkouts", "--json" }, env, 30)
      elseif choice == "root" then
        local root = enter_path("Search folder on the Rex host", "Find checkouts")
        if root then
          listing = request({ launcher, "palette-checkouts", "--json", "--project-root=" .. root }, env, 30)
        end
      else
        local path = choice
        if choice == "path" then
          path = enter_path("Git checkout path on the Rex host", "Share checkout")
        end
        if path then
          local selected = launch_context(path, env)
          if type(selected.checkout) ~= "string" or (choice ~= "path" and selected.checkout ~= path) then
            error("No Git checkout found at " .. path, 0)
          end
          return selected
        end
      end
    end
  end

  register("launch", "Launch", "Launch a local sandbox in a new Rex session.", function(ctx, server, env)
    local context = choose_checkout(launch_context(focused_directory(ctx, server), env), env)
    if not context then
      return
    end
    local checkout = type(context.checkout) == "string" and context.checkout or nil
    local program = answer(rex.ui.pick({ title = "Launch Agent Sandbox: Program", items = context.programs }))
    if program == nil then
      return
    end
    local name = answer(rex.ui.input({ title = "Sandbox name", placeholder = context.name, confirm = "Continue" }))
    if name == nil then
      return
    end
    name = name:match("^%s*(.-)%s*$")
    if name == "" then
      name = context.name
    end
    local argv = { launcher, "run", "--rex", "--json", "--name=" .. name }
    if program ~= "shell" then
      argv[#argv + 1] = "--agent=" .. program
    end
    if checkout then
      argv[#argv + 1] = "--mount-git=" .. checkout
    end
    if program ~= "shell" then
      local choice = answer(rex.ui.pick({
        title = "Agent login",
        items = {
          { id = "private", title = "Sign in inside sandbox" },
          { id = "share", title = "Use existing host login" },
        },
      }))
      if choice == nil then
        return
      end
      if choice == "share" then
        argv[#argv + 1] = "--use-host-login"
        if program == "claude" or program == "opencode" then
          local title = program == "claude" and "Private Claude setup-token file"
            or "Private OpenCode credential export file"
          local path = answer(rex.ui.input({ title = title, placeholder = "Absolute file path", confirm = "Continue" }))
          if path == nil then
            return
          end
          argv[#argv + 1] = "--login-file=" .. path:match("^%s*(.-)%s*$")
        end
      end
      local prompt = answer(rex.ui.input({ title = "Initial prompt (optional)", confirm = "Continue" }))
      if prompt == nil then
        return
      end
      if prompt:match("%S") then
        argv[#argv + 1] = "--prompt=" .. prompt
      end
    end
    local confirmed = answer(rex.ui.pick({
      title = "Confirm sandbox launch",
      items = {
        {
          id = "launch",
          title = "Launch " .. name,
          subtitle = program,
          detail = checkout and "Share read/write: " .. checkout or "No shared checkout",
        },
      },
    }))
    if not confirmed then
      return
    end
    return complete(ctx, request(argv, env, 300), "Created sandbox " .. name)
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
      if #items == 0 then
        error("No " .. state .. " Rex sandboxes.", 0)
      end
      local name = answer(rex.ui.pick({ title = title .. " Agent Sandbox", items = items }))
      if name == nil then
        return
      end
      local argv = { launcher, verb, "--json", "--name=" .. name }
      if verb == "stop" then
        local confirmed = answer(rex.ui.pick({
          title = "Stop " .. name .. "?",
          items = {
            { id = "cancel", title = "Cancel" },
            {
              id = "stop",
              title = "Stop sandbox",
              detail = "All guest processes end. Sandboxes created with --rm lose their guest files.",
            },
          },
        }))
        if confirmed ~= "stop" then
          return
        end
      else
        argv[#argv + 1] = "--detach"
      end
      local completed = verb == "start" and "Started sandbox " or "Stopped sandbox "
      return complete(ctx, request(argv, env, 300), completed .. name)
    end)
  end
  lifecycle("start", "Start", "stopped")
  lifecycle("stop", "Stop", "running")
end
