local settings = rex.settings
require("agent_sandbox.control")(settings.launcher, require("agent_sandbox.workflows"), settings.version)
