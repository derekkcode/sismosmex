# sismosmex

## Detección sísmica (arquitectura GlobalQuake)

El detector ([src/server/seedlink/detector.ts](src/server/seedlink/detector.ts)) sigue el canal de
[GlobalQuake](https://github.com/xspanger3770/GlobalQuake) adaptado a TypeScript. Cada paquete SeedLink pasa por:

1. **Evento por estación** (`gq-analysis.ts`): la componente vertical se filtra (Butterworth orden 3, 2 - 5 Hz) y se
   compara el promedio corto con el de fondo. Un evento nace cuando el cociente supera el umbral (4.75, con las
   condiciones de GlobalQuake). No hay pisos de PGA ni un número mínimo de estaciones en esta etapa, por lo que un sismo
   pequeño junto a una sola estación sí abre su evento. Una llegada mucho más fuerte dentro de un evento abierto por
   ruido abre uno nuevo: el ruido no tapa al sismo.
2. **Llegada P** (`p-picker.ts`): el instante exacto del arribo se lee con el criterio de información de Akaike (Maeda,
   1985) en la banda de 1 - 10 Hz, que no llega tarde en los arribos emergentes como el cruce de un umbral.
3. **Asociación** (`gq-associator.ts`): entre todas las llegadas recientes de la red se busca el hipocentro con más
   evidencia: las llegadas que explica **menos** las estaciones cercanas, con datos, que debieron registrarlo y callaron
   (Rydelek y Pujol, 2004; Horiuchi et al., 2005). Una lectura de ruido queda fuera en vez de contaminar el grupo, y
   varios sensores en un mismo sitio cuentan como uno. Las estaciones vecinas con llegadas compatibles que aún no
   alcanzan para un sismo quedan como *candidato* (`gq-cluster.ts`).
4. **Hipocentro** (`gq-hypocenter.ts`): búsqueda en espiral de Vogel sobre latitud, longitud y profundidad con el modelo
   regional de tiempos de viaje (`travel-time.ts`). Un sismo se declara cuando al menos **4 llegadas son correctas**
   (>= 50 % de las usadas), la cobertura angular y la incertidumbre son aceptables y no faltan llegadas evidentes.
   Con menos de 6 llegadas los tiempos no bastan para acotarlo y se conserva el hipocentro del asociador. La calidad
   (S, A, B, C, D) sigue los criterios de GlobalQuake. Durante el primer minuto el sismo se contrasta con toda la red:
   puede reubicarse o retirarse.
5. **Sismos lejanos** (`gq-wavefront.ts`): la onda P de un gran sismo a miles de km cruza la red como un frente plano a
   más de ~12 km/s. Si ese frente ajusta mejor que el hipocentro regional, no se declara un sismo local.
6. **Magnitud** (`magnitude.ts`): ML de Hutton & Boore (1987) con la amplitud Wood-Anderson sintética de cada estación
   a menos de 320 km (mediana). Contra cinco sismos reales M3.3 - M5.1 (red BC, CICESE, y MX/G/II) la mediana por sismo
   queda entre -0.5 y +0.1 unidades del catálogo; el valor crece conforme llegan las ondas S, por lo que la primera
   magnitud publicada suele ser menor que la final.

### Qué es un sismo confirmado

Un sismo localizado nace **preliminar** y solo pasa a **confirmado** con evidencia explícita; el paso del tiempo no
confirma nada:

| Base | Condición |
| --- | --- |
| `NETWORK` | >= 6 llegadas correctas con calidad S - C, o >= 5 con >= 80 % correctas, RMS <= 0.8 s e incertidumbre <= 50 km; en ambos casos lo registró >= 60 % de los sitios que debían hacerlo |
| `S_WAVE` | en >= 2 sitios independientes el pico de la sacudida cae en la ventana de la onda S esperada y supera 4 veces el ruido previo de la propia estación (con >= 4 sitios en el sismo) |
| `SSN` | el sismo coincide con uno del Servicio Sismológico Nacional (origen y llegadas P compatibles) |

Tres estaciones coherentes solo son un *candidato*: no suena ni entra al historial. Si sus llegadas forman un
epicentro creíble, el mapa lo anima en amarillo (destello y frentes de onda), igual que un sismo aún sin confirmar.
Con el sismo confirmado, el mapa se colorea con hexágonos (de 15 km) solo donde se siente: la intensidad esperada según la distancia al
epicentro (cerca de él, la máxima estimada) o la que registró cada estación, que se extiende a su alrededor y baja un
grado cada 25 km; manda la mayor. Los estados no se colorean completos. El sonido meow suena una sola vez, cuando el
sismo se confirma y es moderado o mayor (intensidad IV o M 5). La alerta sísmica tiene su propio sonido,
wawa-wawa.mp3, y solo suena con ella: con `alerta [segundos]` en la consola del servidor, con el comando `alerta` por
WhatsApp (solo en los monitores conectados; no se envía a los grupos) o en el simulacro nacional.
El sonido de detección suena una sola vez, cuando el sismo se confirma (ya con el epicentro ubicado), seguido de la
locución del boletín; mientras se calcula el epicentro no suena.

Los sismos que el SSN publica y que la red no pudo localizar por sí sola (uno a tres sitios) se corroboran con el RSS
del SSN: si, pasados 90 s, las estaciones tienen una llegada P fuerte (cociente >= 16, a <= 300 km) compatible con el
hipocentro del SSN (+/- 2.5 s + 3 % del tiempo de viaje), el sismo se registra como detectado en esas estaciones y
confirmado por el SSN.
Si ninguna estación lo registró, queda constancia en el registro del servidor (M >= 3) para evaluar la cobertura.

## Vigilancia de tsunamis

El monitor no calcula tsunamis: muestra los boletines de los centros oficiales
([src/server/tsunami](src/server/tsunami)).

| Fuente | Cobertura | Consulta |
| --- | --- | --- |
| [CAT](https://diredimoat.semar.gob.mx/cat/centroAlertasTsunamis.html), Secretaría de Marina | Costas de México | cada 30 s |
| [PTWC](https://www.tsunami.gov/), NOAA | Pacífico, Caribe y Atlántico | cada 60 s |

Los boletines de un mismo sismo forman una sola alerta, y en las costas de México manda el CAT. Se ignoran las pruebas,
los simulacros y los informativos. La alerta termina con la cancelación oficial o si no hay boletines nuevos (24 h el
CAT, 6 h el PTWC).

El color de cada costa depende de la altura esperada: morado (más de 3 m), rojo (1 a 3 m), amarillo (0.3 a 1 m),
celeste (menos de 0.3 m) y naranja (olas peligrosas aún sin altura calculada).

En la consola del servidor, `tsunami` inicia un simulacro con los boletines reales del sismo M 7.4 de Chiapas del
17/07/2026 y `tsunami stop` lo termina. Para simular el tsunami de cualquier sismo, ver [Tsunamis](#tsunamis).

**No sustituye a los avisos de Protección Civil y de la Secretaría de Marina.** Si en la costa se siente un sismo fuerte
o largo, hay que subir a un lugar alto sin esperar un boletín.

## Reportes en WhatsApp

El servidor puede enviar los sismos, con la imagen de su epicentro, a grupos de WhatsApp
(`src/server/whatsapp`). Se conecta como dispositivo vinculado con la librería Baileys, que **no es oficial**: va contra
las condiciones de WhatsApp y el número puede ser bloqueado, así que conviene usar uno que no sea personal.

En la consola del servidor:

1. `whatsapp vincular` y escanear el código QR con el número que enviará los reportes.
2. `whatsapp prueba` envía un reporte de muestra al propio número.
3. `whatsapp grupos` y `whatsapp grupo 1 4 5` eligen hasta tres grupos; `whatsapp activar` empieza a enviar.

`whatsapp magnitud`, `whatsapp pausar` y `whatsapp desvincular` cambian la magnitud mínima (4.5), detienen los envíos y
cierran la sesión. Los mismos comandos, sin la palabra `whatsapp`, se pueden escribir por WhatsApp, y la respuesta llega
al mismo chat: en el chat del número consigo mismo o desde el número de un administrador. Los administradores se ponen
en la variable `WHATSAPP_ADMINS` (números con código de país, separados por comas) o con `whatsapp admin agregar
[número]`; los mensajes de cualquier otro número se ignoran. `whatsapp grupo prueba [n]` elige un grupo que recibe los
reportes de `whatsapp prueba` y `whatsapp prueba tsunami`, nunca los reales.

Con los reportes activados también llegan a los grupos las alertas oficiales de tsunami (CAT-SEMAR y PTWC) que incluyen
costas de México, sin importar la magnitud mínima: el aviso con el peligro y la hora de llegada por estado, y una imagen
con las costas coloreadas según el peligro, como en el panel de tsunamis; una
actualización con cada boletín nuevo y el fin de la alerta. El primer aviso espera un minuto a que el CAT publique la
tabla de alturas. Los simulacros nunca se envían a los grupos.

Además de los grupos se puede publicar en un canal de WhatsApp, que no tiene límite de seguidores. El canal se crea desde
WhatsApp en el teléfono del número vinculado (el bot debe ser su dueño o administrador) y se elige con su enlace:
`whatsapp canal https://whatsapp.com/channel/...`, y luego `whatsapp canal activar`. El canal recibe todos los sismos de
México que publica el SSN, los reportes preliminares del monitor (sin esperar a que rebasen M 5) con su actualización
cuando llegan los datos del SSN, los sismos del extranjero desde M 6.5 y las alertas de tsunami. `whatsapp canal
magnitud [m]` pone una magnitud mínima (0: todos), `whatsapp canal prueba` publica un reporte de prueba y `whatsapp canal
pausar` detiene las publicaciones.

La sesión se guarda fuera del proyecto (`~/.sismosmex/whatsapp`, o `WHATSAPP_DIR`):
equivale a una contraseña. Se conserva al reiniciar o actualizar el servidor.

En Railway, donde no hay consola:

1. Agrega un volumen al servicio. La sesión y los ajustes se guardan en él (`whatsapp/`) y no se pierden al actualizar.
2. En las variables del servicio agrega `WHATSAPP_NUMERO` con el número del chip, con código de país y sin `+` ni
   espacios. `whatsapp` en la consola de una computadora donde ya esté vinculado muestra el número como lo usa WhatsApp.
3. Al arrancar aparece en los registros un código de 8 letras. En el teléfono del chip: WhatsApp > Dispositivos
   vinculados > Vincular un dispositivo > Vincular con el número de teléfono, y escribe el código.
4. En el chat del chip consigo mismo, o desde un administrador, escribe `grupos`, `grupo 1 2 3` y `activar`.

Usa un solo servidor con el número (`whatsapp desvincular` en la computadora). Si la computadora ve que otro servidor
envía reportes a los grupos, pausa los suyos para que no lleguen repetidos.

Se reportan los sismos que publica el SSN, a menos de 150 km de México o desde M 6. Si el monitor detecta y confirma uno
mayor a M 5.0 se adelanta un reporte preliminar, 45 s después de confirmarse para que la magnitud se estabilice, y se
actualiza cuando llegan los datos del SSN. Si un sismo enviado se cancela se envía una corrección. Las simulaciones nunca
se envían, y como máximo se reportan 10 sismos por hora, salvo los de M 5.5 o más.

## Reportes en Discord

El servidor puede publicar los mismos reportes en canales de Discord (`src/server/discord`) con un webhook, que es la forma
oficial y no necesita vincular ninguna cuenta:

1. En Discord, en el canal: Editar canal > Integraciones > Webhooks > Nuevo webhook. Ahí se eligen el nombre y la foto con
   los que se publica. Copia su enlace.
2. Ponlo en la variable `DISCORD_WEBHOOK_URL` del servidor (en Railway, en las variables del servicio). Para varios canales,
   separa los enlaces con comas. El enlace es como una contraseña: quien lo tenga puede publicar en el canal.
3. `discord prueba` publica un reporte de muestra.

Se publican todos los sismos de México, también los preliminares del monitor, los del extranjero desde M 6.5 y las alertas de
tsunami, con las mismas reglas que el canal de WhatsApp. Cuando llegan los datos del SSN, el reporte preliminar se corrige en
el mismo mensaje. Las simulaciones y los simulacros nunca se publican.

En Railway empieza a publicar al arrancar; en una computadora queda en pausa hasta escribir `discord activar`, para no repetir
los reportes. `discord magnitud [m]` y `discord pausar` cambian la magnitud mínima (0: todos) y detienen las publicaciones.
Los comandos se escriben en la consola o por WhatsApp. Los reportes ya enviados se recuerdan en el volumen de Railway
(`discord/`) o en `~/.sismosmex/discord`.

## Simulación de sismos

En la consola del servidor, `sim` simula un sismo en todos los monitores conectados, con la magnitud, las coordenadas,
la profundidad y, si se quiere, la fecha y hora de México:

```
sim 7.1 18.40 -98.72 57 2017-09-19 13:14:40
sim 6.8 (16.85, -99.90) (20) (19/09/2026 08:30)
sim stop
```

Los sismos severos desde 2010 (M 6.5 o más en México y Centroamérica, del USGS) vienen precargados y numerados del
más antiguo al más reciente: `sim lista` los muestra (`sim lista 2017`, `sim lista chiapas` o `sim lista tsunami`
filtran) y `sim #20` simula el número 20 a su fecha y hora, con su tsunami si lo genera. La lista se actualiza con el
USGS cada 12 horas: los sismos nuevos se suman al final sin cambiar los números de los demás.

- Con una fecha pasada los monitores cambian su reloj a esa fecha, 15 s antes del sismo, y cargan el historial de los
  7 días previos (catálogo de USGS más lo que registró el monitor). Sin fecha, el sismo ocurre en 2 s.
- Las ondas P y S salen del hipocentro con el mismo modelo de tiempos de viaje del detector y sacuden las estaciones
  según la distancia y la magnitud: todas las de México, aunque no estén transmitiendo, y las de otros países que
  transmiten. El visor Swarm muestra la señal simulada de cada estación.
- La red lo detecta como un sismo real: primero un posible sismo, luego reportes que corrigen el epicentro y la
  magnitud con las llegadas de cada estación, la confirmación y, a los 2 min, el reporte final con los datos exactos.
  Un sismo muy pequeño o lejano de las estaciones puede no detectarse.
- Se ve igual que un sismo real, sin ninguna marca de simulación. Termina sola a los 5 min del sismo, con `sim stop` o
  si ocurre un sismo real. Nunca se envía a WhatsApp ni se guarda en el historial. Si el monitor se reconecta a media
  simulación, la continúa sin repetir los pulsos ni los sonidos.

### Tsunamis

Un sismo en el mar de M 7.0 o más y a menos de 100 km de profundidad genera además su tsunami, con la alerta como la
publicarían los centros oficiales: el PTWC a los 6 min (países y hora de llegada), el CAT a los 9 min (estados de
México con la altura y la hora de llegada en cada puerto), seguimientos cada 30 min con las alturas medidas cuando
llegan las olas y la cancelación 90 min después de la última llegada peligrosa. Cuando termina el sismo (a los 5 min)
el reloj salta a 10 s antes de la alerta, para no esperar en blanco. Mientras dura la alerta la simulación sigue (con
`sim stop` termina). `tsunami <magnitud> <latitud longitud> [profundidad] [fecha hora]` hace lo mismo, pero
avisa si ese sismo no generaría un tsunami (en tierra, profundo o menor a M 7):

```
tsunami 8.2 14.761 -94.103 45.9 2017-09-07 23:49:18
```

Las alturas siguen a Abe (1995), log H = M - log R - 5.8 (H en m, R en km), menores si el sismo es profundo; las olas
viajan a ~720 km/h en mar profundo y tardan más en la plataforma continental, y a los puertos del Golfo de California
llegan rodeando Cabo San Lucas. Con el sismo de Huatulco de 2020 (M 7.4) da 0.67 m en Oaxaca (se midieron ~0.7 m) y
con el de Chiapas de 2017 (M 8.2), 1.2 m en Chiapas. La alerta simulada tampoco se envía a WhatsApp.

### Grabación y reproducción de sismos reales

Cada sismo que el monitor detecta y confirma (M 3 o más) se graba solo: todo lo que recibieron los monitores, con su
hora (los datos de cada estación, el posible sismo, cada reporte, las cancelaciones y las alertas), desde 1 min antes
del origen hasta 5 min después, más la señal de las 15 estaciones más cercanas para el visor Swarm y la alerta de
tsunami si la hubo. Se guarda comprimido (unos cientos de KB) en la colección `recordings` de MongoDB, la misma base
del historial; sin base configurada, en `data/recordings`. Quedan las 40 más recientes (`RECORDINGS_KEEP`) y todas las
de M 5.5 o más.

```
replay          (lista de sismos grabados, el más reciente primero)
replay 1        (reproduce el número 1)
replay stop
```

La reproducción manda a los monitores los mismos mensajes, en el mismo orden y a la misma hora, con el reloj y el
historial de esa fecha (15 s antes del origen). Los monitores los procesan igual que en vivo, así que se ve y suena
como cuando ocurrió, y mientras dura ignoran los datos en vivo. Al terminar regresan a la hora, las estaciones y el
historial reales. Un sismo real la termina. Tampoco va a WhatsApp ni se guarda en el historial.

Sin consola (por ejemplo, en el servidor de producción), lo mismo se hace con `POST /api/simulation` y la
clave de administrador: `{ "key": "...", "command": "7.1 18.40 -98.72 57 2017-09-19 13:14:40" }`, `"#20"` (del
catálogo) o `"replay 1"` lo inicia y `{ "key": "...", "stop": true }` lo termina. `GET /api/simulation/catalog`
da el catálogo y `GET /api/recordings`, las grabaciones.

Si un endpoint se abre directo en el navegador, solo sale la posdata en letras verdes de 8 bits; el iconito `{}` de la
esquina (o agregar `?raw=1`) abre el JSON. Las apps, `fetch` y `curl` reciben el JSON de siempre.

## Ventana de la comunidad y guía de uso

Al abrir el monitor sale una ventana pequeña que invita al Discord y al WhatsApp oficiales
(`desing/scripts/community-ui.js`; los enlaces están en `COMMUNITY_LINKS` y los iconos en pixel art, en
`pixel-icons.js`). Aparece siempre, a menos que se marque «No volver a mostrar».

La primera vez, al cerrarla se abre la guía «Cómo usar el monitor» (`guide-ui.js`): seis páginas con una copia de cada
parte del monitor y líneas punteadas hacia su explicación, o números en el teléfono. El contenido está en
`guide-pages.js` y los textos en `i18n.js`. Las copias usan las mismas funciones y estilos que los paneles reales, así
que cambian con ellos; los datos son inventados y llevan la etiqueta «Ejemplo». Las dos se pueden volver a abrir en
**Ajustes > Ayuda**.

Un sismo, una alerta de tsunami o un simulacro nacional las quitan para no tapar el monitor. Tampoco salen cuando la
página se recarga sola por una versión nueva.

## Página 404

Una dirección que no existe responde 404 con `404.html`, en el idioma que se eligió en el monitor y con un botón para
abrirlo. Va sola, sin el código del monitor (`desing/styles/not-found.css`), y la manda `src/server/site.ts`. Nadie la
guarda en caché: antes, si alguien pedía un archivo nuevo segundos antes de que existiera, recibía el inicio en su lugar
y Cloudflare podía repetirlo por 4 h.

El 404 es una animación en pixel art dibujada en un `<canvas>` por el script de ese mismo archivo: el pulso del logo
recorre la línea, dibuja el número y manda a volar a la primera estación. Queda su hueco, las demás brincan con el color
de su intensidad y se ponen tristes, y al rato regresa en paracaídas. Quien pide menos movimiento en su equipo ve una
imagen fija. Para retocar un dibujo basta con cambiar sus letras: cada una es un cuadrito de color.

## Mapa

El mapa lleva el relieve del mar, la tierra en gris verdoso, las costas y los estados con línea gruesa y, más delgados,
los distritos de México y los departamentos de Centroamérica (`desing/scripts/map-layers.js`). Los hexágonos de un sismo
van debajo de los estados. Tres archivos de `desing/map` lo forman:

| Archivo | Contenido | Origen |
| --- | --- | --- |
| `geography.json` | Costas, fronteras, estados, distritos y lagos | Marco Geoestadístico del INEGI (municipios), distritos de la Secretaría de Agricultura y Natural Earth |
| `sea-floor.webp` | Relieve del mar alrededor de México | ETOPO 2022 de la NOAA |
| `sea-floor-world.webp` | Relieve del mar del mundo; solo se descarga si se ve | ETOPO 2022 de la NOAA |

`python scripts/build-map.py CARPETA_DE_DESCARGAS desing/map` los vuelve a armar; al inicio del script está de dónde se
descarga cada dato.

El motor guarda el mapa ya dibujado en una imagen un poco más grande que la pantalla y solo la mueve o la estira; la
vuelve a dibujar cuando cambia lo que muestra o cuando el mapa se queda quieto en otro lugar (`updateMapCache`).

**Ajustes > Mapa y escalas > Mapa clásico** regresa al mapa anterior (`map-classic.js`), que descarga sus propios archivos
solo si se elige. La imagen de los reportes de WhatsApp y Discord usa ese mapa.

## Reloj y señal

El reloj da la hora exacta del centro de México, esté donde esté quien lo mira (`desing/scripts/mexico-clock.js`). La toma del
servidor, porque el reloj de cada equipo puede ir adelantado o atrasado; en una simulación da la hora simulada. Si se pierde
la conexión se pone rojo y se detiene en la hora del último dato que llegó; al volver, marca otra vez la hora exacta.

La conexión se da por perdida si se cierra el WebSocket, si el equipo se queda sin red o si en 6 s no llega nada
(`checkConnection` en `seedlink-ui.js`). Un WebSocket abierto pero mudo por 15 s, como queda al reiniciar el módem, se
cambia por otro.

Junto a la hora hay tres rayitas con el ping, lo que tarda una consulta en ir al servidor y volver
(`desing/scripts/ping-signal.js`): 3 verdes hasta 300 ms, 2 amarillas hasta 800 ms y 1 roja si tarda más. Sin conexión se
encienden una tras otra, como en un teléfono que busca señal. Con **Ajustes > Conexión > Mostrar latencia** pasan a la
derecha, a la misma altura, con los milisegundos escritos o «Reconectando». Se mide con la consulta de versión que la página
ya hace cada 4 s y cuenta el mejor de los últimos tres: una respuesta lenta suelta no mueve las rayitas.

Al final de Ajustes están las estaciones en línea y la versión del monitor, que es la de `package.json`: hay que subirla en
cada actualización.

## Vista de teléfono y Ajustes

En pantallas de hasta 600 px de ancho el monitor usa la vista de teléfono (`desing/styles/mobile.css`): el mapa arriba, un
panel que se desliza sobre él con las tarjetas en dos columnas y las pestañas abajo. Un teléfono acostado y una tableta
usan la vista de computadora. Son los mismos elementos en las dos vistas; el ancho está en `PHONE_QUERY`
(`display-settings.js`) y se repite en `mobile.css` y `guide.css` (`tests/phone-view.test.mjs` revisa que coincidan).

El panel de Ajustes es igual en las dos (`desing/styles/settings.css`). La leyenda del mapa se recuerda por separado: en
la computadora empieza abierta y en el teléfono se abre con el botón de colores.

**Ajustes > Sacudidas > Ignorar sacudidas sin reportes** está activado al inicio. Una estación que se sacude sola casi
siempre registra ruido cercano: mientras no haya un sismo detectado, ni un candidato con epicentro cuya onda ya la haya
alcanzado, no sale en Tiempo Real, el zoom automático no la sigue y no lleva anillo naranja (`ignoresShaking` en
`monitor-engine.js`). Su punto en el mapa sí cambia de color. Al desactivarlo se muestra toda estación que pase de
0.7 gal durante 3 s.

Los colores de la interfaz están al inicio de `desing/styles/monitor.css`.

## Pruebas

`npm test` ejecuta las pruebas de regresión y `npm run build` verifica la compilación del cliente. Las pruebas no
modifican MongoDB ni los perfiles de ruido.

- Señales sintéticas (`tests/helpers/synthetic-seismograms.mjs`): análisis por estación, agrupamiento, localización,
  confirmación, SSN, cancelación y DSP.
- **Registros reales** (`tests/fixtures`, `tests/real-data.test.mjs`): fragmentos de la componente vertical de la red BC
  (CICESE) obtenidos de los servicios FDSN de EarthScope (datos abiertos), con la sensibilidad real de cada canal.
  Incluyen el sismo M3.3 ml del 27/12/2022 al ESE de Maneadero, B.C., a 16 km de BC.VTX (la situación de un sismo cerca
  de una estación), y 3 minutos de ruido diurno en cinco estaciones ruidosas. Verifican que el sismo se declara a los
  ~18 s con el epicentro a < 15 km, que se confirma con cuatro o más estaciones, que tres estaciones solo dan un
  candidato, que dos estaciones se corroboran con el SSN y que el ruido real no produce eventos.

- **Tsunamis** (`tests/tsunami.test.mjs`): boletines reales del CAT y del PTWC de los sismos de Chiapas (2026) y
  Kamchatka (2025).

Estas pruebas no sustituyen la validación continua con estaciones operativas y una revisión sismológica antes de usar
el sistema para alertas.

## Límites conocidos

- Con menos de 4 estaciones coherentes el sismo no se localiza por sí solo: depende de la corroboración del SSN
  (disponible unos minutos después) o de que más estaciones lo registren.
- Con menos de 6 llegadas la profundidad es solo orientativa y la magnitud solo usa la componente vertical, que suele
  quedar por debajo del ML publicado.
- Las estaciones muy ruidosas (p. ej. Raspberry Shake urbanas) pueden abrir eventos aislados; un sismo falso necesita
  llegadas P compatibles en varias estaciones vecinas.
- Un sismo con todas las estaciones de un mismo lado (costa afuera) puede quedar ubicado a más de 100 km.
- Un telesismo que solo dispara unas pocas estaciones muy juntas aún puede confundirse con un sismo local: hacen falta
  5 llegadas repartidas en más de 130 km para reconocer el frente plano.

## Validación con sismos reales

Registros reales de EarthScope (Baja California y Centroamérica, M2.9 - M6.5, 2023 - 2025) reproducidos por el motor
completo y comparados con el catálogo del USGS. Los 37 sismos de validación **no se usaron para ajustar** el algoritmo:

| | Antes (37 sismos) | Ahora (37 sismos) |
| --- | --- | --- |
| Detectados / confirmados | 36 / 35 | 36 / 36 |
| Primera detección tras el origen (mediana / p90) | 33 s / 46 s | 28 s / 37 s |
| Confirmación (mediana / p90) | 39 s / 56 s | 30 s / 40 s |
| Error de la primera ubicación (mediana / p90) | 33 km / 96 km | 21 km / 43 km |
| Error de la ubicación final (mediana / p90) | 10.5 km / 32 km | 8.9 km / 24 km |

La magnitud final queda unas 0.3 - 0.4 unidades por debajo del catálogo (que suele publicar mb).
