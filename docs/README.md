# Documentation

Filament puts typed endpoint rules beside each route. Application-wide
middleware
reads those rules to decide which policies apply; request-local context carries
data between policies and handlers.

## Start here

- [Getting started](getting-started.md): installation and a first application
- [Examples](../examples/README.md): runnable applications organised by topic

## Understand the framework

- [Routing and endpoint rules](routing.md): defaults, overrides and request
  context
- [Middleware contract](middleware.md): results, priority and cancellation
- [Request lifecycle](request-lifecycle.md): processing stages, hooks and errors
- [Responses and headers](responses.md): buffering, streaming and disconnects
- [Observability](observability.md): collection settings, filtering and proxy
  trust

## Reference

- [Application API](application.md): creation, registration and request fields
- [Release notes](release-notes.md)
- [Tests](../tests/README.md)
