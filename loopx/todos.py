"""Historic Todo imports with guarded lazy compatibility ownership."""

from __future__ import annotations

from importlib import import_module

_PUBLIC_COMPAT_REEXPORTS: dict[str, str] = {
    "ARCHIVE_COMPLETED_DEFAULT_MAX_ACTIVE_DONE": "loopx.control_plane.todos.completed_archive",
    "add_goal_todo": "loopx.control_plane.todos.mutation_api",
    "archive_completed_todos": "loopx.control_plane.todos.mutation_api",
    "complete_goal_todo": "loopx.control_plane.todos.mutation_api",
    "list_goal_todos": "loopx.control_plane.todos.list_readback",
    "resolve_todo_state": "loopx.control_plane.todos.path_resolution",
    "resolve_todo_state_path": "loopx.control_plane.todos.path_resolution",
    "section_bounds": "loopx.control_plane.todos.active_state_editing",
    "supersede_goal_todo": "loopx.control_plane.todos.mutation_api",
    "todo_blocks": "loopx.control_plane.todos.active_state_editing",
    "update_goal_todo": "loopx.control_plane.todos.mutation_api",
}
_LAZY_PUBLIC_COMPAT_REEXPORTS: frozenset[str] = frozenset(_PUBLIC_COMPAT_REEXPORTS)
_ALIASES: dict[str, str] = {}


def __getattr__(name: str) -> object:
    if name not in _LAZY_PUBLIC_COMPAT_REEXPORTS:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
    owner = _PUBLIC_COMPAT_REEXPORTS[name]
    value: object = getattr(import_module(owner), _ALIASES.get(name, name))
    globals()[name] = value
    return value


def __dir__() -> list[str]:
    return sorted(set(globals()) | set(_PUBLIC_COMPAT_REEXPORTS))
