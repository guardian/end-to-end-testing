---
"@guardian/end-to-end-testing": minor
---

Add opt-in HTTP readiness polling and Docker exit monitoring for already-started containers. Callers can cancel readiness checks without changing the default `ApplicationContainer` startup behavior.