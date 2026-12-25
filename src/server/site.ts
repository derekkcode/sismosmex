import path from 'path';
import express, { type Express } from 'express';

/**
 * Archivos de la página del monitor: dist, public y las capas del mapa, que el navegador pide con fetch.
 * Nunca la carpeta del proyecto, donde están las fuentes y el .env.
 */
export function serveSite(app: Express, root: string): void {
  const dist = path.join(root, 'dist');
  app.use(express.static(dist));
  app.use(express.static(path.join(root, 'public')));
  app.use('/desing/map', express.static(path.join(root, 'desing', 'map')));

  // Lo que no existe responde 404 con su página. No se guarda en caché: al publicar una versión, alguien puede pedir
  // un archivo nuevo segundos antes de que exista
  app.get('/{*splat}', (_req, res) => {
    res.status(404).set('Cache-Control', 'no-store').sendFile(path.join(dist, '404.html'));
  });
}
