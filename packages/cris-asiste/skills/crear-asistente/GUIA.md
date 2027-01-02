# Guía: crea tu propio asistente personal

Esta guía es para ti, aunque nunca hayas usado una terminal. Al final tendrás un asistente con el
nombre que tú le pongas, que conoce tus metas, guarda notas en una carpeta tuya y te ayuda a
organizarte. Lo armamos juntos.

**Antes de empezar necesitas**

- Una cuenta de Claude con plan de pago (Pro o superior).
- Claude Code. La forma más sencilla es la pestaña **Code** dentro de Claude Desktop. [CAPTURA 1: pestaña Code]
- Unos 30 minutos para la primera vez.
- Una carpeta nueva y vacía donde vivirá tu asistente, por ejemplo en Documentos.

> Los nombres de los menús cambian con las versiones. Si algo no está donde dice la guía, busca una
> opción parecida y cuéntanos en github.com/pappcorn/universe/issues para corregirla.

## Parte 1. Abre Claude Code en tu carpeta

**Opción A. Desde Claude Desktop (sin terminal)**

1. Abre Claude Desktop y haz clic en la pestaña **Code**.
2. Elige **Select folder** (Seleccionar carpeta) y escoge tu carpeta nueva y vacía. [CAPTURA 2: elegir carpeta]

**Opción B. Desde la terminal**
Instalación oficial de Claude Code (en Mac, Linux o WSL):

```
curl -fsSL https://claude.ai/install.sh | bash
```

En Windows PowerShell: `irm https://claude.ai/install.ps1 | iex`. Después abre una terminal nueva,
entra a tu carpeta y escribe `claude`. Si necesitas ayuda para abrir una terminal, pídesela a Cris Coach en pappcorn.ai.
Fuente: documentación oficial de Claude Code. Si el comando falla, avísanos antes de insistir.

## Parte 2. Instala la skill y elige tu camino

1. Instala la skill una sola vez. En Claude Code lo más sencillo es el plugin: escribe
   `/plugin marketplace add pappcorn/universe` y luego `/plugin install cris-asiste@pappcorn-plugins`.
   Si prefieres subirla como `.zip` a Claude Desktop, descarga
   [`crear-asistente.zip`](https://pappcorn.github.io/universe/kits/crear-asistente.zip), y en **Customize**, **Skills**, haz clic en **+** y
   **Upload a skill**. (Necesitas tener activada la opción **Code execution
   and file creation** en Ajustes, Capacidades.) [CAPTURA 3]
2. En Claude Code, escribe: **"Quiero crear mi propio asistente"**. [CAPTURA 4]
3. La guía del kit te pregunta cuál camino prefieres.

### Camino 1. "Lo armamos con el script"

La guía del kit te explica el comando y lo corre por ti, o te dice exactamente qué pegar. Si prefieres no tocar la
terminal, la guía lo corre por ti cuando le des permiso, o eliges el camino 2. Después abres esa carpeta en Claude Code y escribes **"empezar"**. Tu asistente te hará una
entrevista de unos 15 minutos y se configurará solo. [CAPTURA 5: primera entrevista]

### Camino 2. "Lo armo yo, paso a paso"

La guía del kit te hace la entrevista ahora, de a una pregunta. Son cuatro bloques:

1. **Personalidad.** Cómo se llama tu asistente y cómo te habla.
2. **Metas.** Qué haces y qué quieres lograr.
3. **Foco.** Tus áreas y proyectos, qué ignorar y qué nunca debe hacer sin preguntarte.
4. **Herramientas.** Qué usas: Notion, Obsidian, Slack, Gmail, Calendario, Drive, WhatsApp.

Con tus respuestas, la guía escribe los archivos de tu asistente, te muestra cada uno antes de
guardarlo y te pregunta si suena a ti. [CAPTURA 6: borrador de CLAUDE.md]

## Parte 3. Conecta lo que quieras (opcional, de a una)

La guía del kit te explica, para cada servicio: qué acceso concede y cómo quitarlo. Reglas de seguridad que no
cambian:

- **Nunca pegues contraseñas, claves ni tokens en el chat** ni dentro de los archivos del asistente. Los servicios te piden iniciar sesión en el navegador.
- Conecta una herramienta a la vez y prueba que funciona antes de la siguiente.
- Para quitar una conexión: escribe `/mcp` en Claude Code, elige la conexión y **Clear authentication**.

Los conectores de tu cuenta de Claude se activan en `claude.ai/customize/connectors` y luego aparecen en Claude
Code (comprueba escribiendo `/mcp`). [CAPTURA 7: /mcp]

## Parte 4. Cierra y abre Claude Code

Los especialistas se cargan al iniciar. Cierra Claude Code y ábrelo de nuevo en la misma carpeta. Escribe
"hola" y verifica que tu asistente se presenta con el nombre y el tono que elegiste.

## Los avisos de permiso

Antes de enviar, publicar, crear, cambiar o borrar algo en un servicio conectado, y antes de borrar
un archivo, tu asistente se detiene y te muestra un aviso con lo que va a hacer. Léelo. Si es
justo lo que pediste, acepta solo esa vez. Si no lo es, o no lo entiendes, di que no y pregúntale
qué quería hacer. Otras cosas las tiene negadas aunque se lo pidas: las reglas le niegan abrir los
archivos de claves más comunes y editar su propio archivo de reglas, y si intenta cambiarlo por
otro camino, Claude te pregunta. Esas reglas viven en un archivo de la carpeta, no dependen de que
el asistente se acuerde. Reducen lo que puede pasar sin que lo veas, pero no lo cubren todo: tú
sigues siendo quien aprueba lo importante.

### Si creaste tu asistente antes de la versión 0.1.6

Un asistente creado antes de esta versión conserva su archivo de reglas anterior y no trae estos
avisos. Para ponerlo al día sin perder su memoria:

1. Abre el archivo
   [`ajustes.json`](https://github.com/pappcorn/universe/blob/main/packages/cris-asiste/skills/crear-asistente/assets/base/ajustes.json)
   de esta versión y copia todo su contenido.
2. Pégaselo a tu asistente debajo de este mensaje: **"Actualiza tus reglas de permisos. Reemplaza
   todo el contenido del archivo .claude/settings.json de esta carpeta por el texto que va abajo,
   sin cambiarle nada, y dime cuando termines."**
3. Cierra Claude y vuelve a abrirlo en esa carpeta.

Si le habías agregado permisos propios a la lista permitida, vuelve a agregarlos a mano.

## Primera semana

Una lista corta para que el asistente se vuelva tuyo. Marca lo que vayas haciendo.

**Día 1**

- [ ] Dile tres cosas que tienes pendientes y mira dónde las guarda.
- [ ] Pregúntale "qué hago hoy" y corrige lo que no te guste de la respuesta.

**Día 2 a 3**

- [ ] Pégale un texto tuyo (un correo o un mensaje) y pídele que lo mejore con tu voz.
- [ ] Si conectaste calendario o correo, pídele que mire tu semana.

**Día 4 a 5**

- [ ] Cámbiale algo de personalidad: "sé más corto", "háblame más cercano".
- [ ] Revisa tu carpeta de notas (`vault`): ¿entiendes lo que guardó? Pídele ajustar lo que no.

**Día 6 a 7**

- [ ] Pídele la revisión semanal: qué avanzó, qué se quedó pegado.
- [ ] Decide si necesitas un especialista nuevo o una skill para algo que repetiste. Para eso están `/crear-agente` y `/crear-skill`, del mismo kit.

## Si algo sale mal

- **No aparece mi asistente nuevo:** cierra y abre Claude Code en la carpeta.
- **Me pide permiso a cada rato:** los avisos al enviar, publicar, crear, cambiar o borrar algo en un servicio conectado, y al borrar archivos, son a propósito. Si un aviso de otro tipo se repite mucho, pregúntale a tu asistente qué línea habría que agregar a la lista permitida de `.claude/settings.json`. Él te la dicta, pero las reglas le niegan editar ese archivo: lo abres tú y la agregas tú.
- **El script dice que la carpeta tiene contenido:** usa una carpeta nueva y vacía.
- **Una conexión falló:** escribe `/mcp` para ver el estado y vuelve a autenticar. Si sigue, pídele ayuda a Cris Coach en pappcorn.ai.

## Cuidados

- Tu asistente guarda notas en tu computador. Cópialas de vez en cuando a otro lugar.
- Nada sale al mundo (correos, mensajes, publicaciones) sin que tú lo apruebes: tu asistente te muestra un aviso antes y tú decides.
- El asistente ahorra trabajo. No garantiza resultados de negocio.
