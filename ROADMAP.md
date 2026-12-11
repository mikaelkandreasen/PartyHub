# Roadmap

Ideas from the 0.6.0 review that are **not** built yet, in the order they are planned.

## 0.8 - Real bar system
- Inventory: stock per ingredient and keg, deducted when a drink is poured, low-stock alarms.
- Order extras: change notes per item, merge a table's orders into one ticket, print a ticket.
- Bartender workflow: per-bartender "my queue", claim an order.

## 0.9 - Party experience
- Guest DJ: guests propose songs/music, the bartender approves.
- Several scheduled events with their own menu, prices and display profile.
- Guest module: guest list, dietary notes.
- Display profiles (bar TV, entrance TV) with different widgets.

## 1.0 - Platform
- Server-sent events/WebSockets instead of polling.
- Offline-first bar page (queue pours while the Wi-Fi is down).
- Roles (RBAC): owner, manager, bartender, read-only.
- Home Assistant integration (lights, scenes on happy hour).
- Full dashboard.

Not planned: the review's "race condition at orders" - Node and SQLite run synchronously here, so two requests cannot interleave; the insert is now one transaction anyway.
