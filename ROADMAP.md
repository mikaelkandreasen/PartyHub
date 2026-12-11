# Roadmap

Ideas from the 0.6.0 review that are **not** built yet, in the order they are planned.

## Done in 0.8
- Stock per ingredient in cl with automatic deduction, auto "out" and low-stock alarms; order notes; claim an order.

## Done in 0.11
- Offline queue for pours on the bar page; Home Assistant webhook.

## Done in 0.9 and 0.10
- Shopping list, print ticket, "only mine" filter, Guest DJ (request, approve, show on the display).

## Next - Bar system, continued
- Kegs in the same stock list; stock per event.

## 0.10 - Party experience
- Several scheduled events with their own menu, prices and display profile.
- Guest module: guest list, dietary notes.
- Display profiles (bar TV, entrance TV) with different widgets.

## 1.0 - Platform
- Server-sent events/WebSockets instead of polling.
- Roles (RBAC): owner, manager, bartender, read-only.
- Full dashboard.

Not planned: the review's "race condition at orders" - Node and SQLite run synchronously here, so two requests cannot interleave; the insert is now one transaction anyway.
