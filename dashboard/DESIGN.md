# MultiVision dashboard design

The dashboard is a local tool for managing agent tasks, not a marketing site.
Keep the existing indigo identity. Use the dark navigation rail for stable
wayfinding, light working surfaces for reading, and indigo for the current
view and primary action. Warning and success colors accompany written status;
color never grants or implies permission.

- Dashboard: identify the workspace, prioritize recent tasks that need
  attention, and show the new-task shortcut only when submission is available.
- Task Workflow: distinguish new work from saved reports and recorded agent
  events. New task focuses the composer; approval and submission remain
  separate. Search and status filter the loaded items. Folder filters are
  applied to the owner’s whole Recent or Archived history before the list limit.
  An unconfigured install opens Task Workflow without asking for a project. Narrow screens show either the list or task detail and return focus
  to the current row. Label live and recorded status explicitly. The terminal
  is still the place for agent approvals.
- Agent Management: model assignment and roster are separate on desktop and
  stack on smaller screens. A successful assignment check stays concise.
- AI Connections: keep discovery and current readiness separate. Cached
  model results never become assignable without a fresh check.
- Configuration: start with connection state, then offer diagnostics on
  request. Use consistent focus rings, 44px controls, and narrow layouts that
  don't scroll sideways.

No external fonts, dependencies, remote telemetry, or changes to existing
runtime permissions. Use the isolated browser fixture to check both desktop
and phone widths.

## Configuration

Keep Doctor and Preflight read-only and separate from the explicitly run sample task.
The sample checks a compatible Codex role in a project dashboard; it does not ask
the agent to access project files, edit, or test. The Herdr panel points to native
Herdr settings, rather than writing arbitrary terminal configuration. Workspace
closing requires a fresh review of the exact owned, idle workspace. It preserves
reports, tasks, and project files. Agent presets reuse model choices only and
never change role permissions. The built-in CEO profile cannot be edited here.

### Get started

Guide the owner through Herdr readiness, Codex connection and an optional
first project folder. In-app folder registration uses an explicitly entered
empty local folder inside the owner's user folder; other projects remain
available through the documented CLI route. All browser changes use the
private owner session and a single-use, expiring review.
Disconnect only removes verified MultiVision-owned Codex configuration.
The dashboard does not install Herdr or start agents during onboarding.
