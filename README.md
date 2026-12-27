# Security+ SY0-701 · PWA de práctica

App estática (HTML, CSS y JavaScript puro). Sin dependencias ni build.

## Probar en tu computadora
    npx serve .

## Deploy en Vercel
    npx vercel --prod

O sube la carpeta a un repo de GitHub e impórtalo en Vercel con Framework Preset "Other",
sin Build Command.

## Instalar en el teléfono
- iPhone (Safari): Compartir > Agregar a inicio
- Android (Chrome): menú > Instalar app

## Editar preguntas
Están en `data/questions.json`:
- `answer`: clave original del PDF
- `review.suggested`: clave propuesta cuando la original parece incorrecta
- `review.note`: el motivo

Después de cualquier cambio, sube la versión `CACHE` en `sw.js`.
El progreso se guarda en el navegador de cada dispositivo.
