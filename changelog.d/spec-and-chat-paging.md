### Fixed
- **Chat paging refuses a blank position.** Asking the API for older messages with an empty or odd `before` is now an error. It was read as a number, so a blank one gave an empty page.

### Internal
- **The API spec matches what the service accepts.** It said unknown fields in images, log wake rules, Home places and automation rules are refused, and they have always been ignored.
