local flavor = "dev.agent-sandbox.control"

return function(build)
  rex.action({
    name = "open_agent_sandbox",
    title = "Agent Sandbox…",
    description = "Open Agent Sandbox (build " .. build .. ")",
    category = "Agent Sandbox",
    keywords = "isolation container launch start stop inspect",
    args = { screen = "string?" },
    run = function(ctx, args)
      local screen = args and args.screen
      if screen and not ({ launch = true, start = true, stop = true, inspect = true })[screen] then
        error("Choose the launch, start, stop or inspect screen.", 0)
      end
      local session, origin = ctx.session_id, ctx.block_id
      if not session or not origin then
        error("Open Agent Sandbox from a Rex pane.", 0)
      end
      local target = { session_id = session, block_id = origin }
      local anchor = assert(rex.call("session.describe_block", target))
      local server = assert(rex.call("server.status", {}))
      if anchor.block.host_id ~= server.host_id then
        error("Open Agent Sandbox from a local Rex pane.", 0)
      end
      local opened = assert(rex.session.new_layer({
        session_id = session,
        window_id = anchor.block.window_id,
        bounds = { 0.08, 0.09, 0.84, 0.8 },
        focus = true,
        layout = {
          block = { flavor = flavor, options = { session_id = session, origin = origin } },
        },
      }))
      local block = opened.block_ids[1]
      if screen then
        local result, err = rex.call("block.method", {
          session_id = session,
          block_id = block,
          method = "open_screen",
          args = { screen = screen },
        })
        if not result then
          rex.call("block.close", { session_id = session, block_id = block })
          error(err or "Could not open Agent Sandbox.", 0)
        end
      end
      return { rex_session = session, block = block }
    end,
  })
end
