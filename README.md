# Ronqui

Webapp personal para Android (Chrome). Al activarla escucha con el micrófono; cuando detecta
que empiezas a roncar graba 10 minutos y después pone lluvia hasta que la apagas. Por la mañana
muestra a qué hora empezaste a roncar, cuánto tardaste desde que la activaste y el audio.

- Todo ocurre en el teléfono: sin servidor, sin cuenta, sin historial.
- Solo se conserva la última noche (en el navegador) para no perderla si Chrome recarga la página.
- Detector: `detector.js` (energía en 70-900 Hz + ritmo de respiración). Pruebas: `npm test`.
- `?grab=N` acorta la grabación a N segundos (solo para pruebas).
