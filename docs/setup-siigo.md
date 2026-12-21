# Connect your Siigo company

This guide connects your assistant to **your company in Siigo Nube**, through
Siigo's official API, with your own API credential. Nothing goes through
PappCorn or anyone else: the connector runs on your machine and talks only to
`https://api.siigo.com`.

Budget **about 20 minutes**, most of it trying things in Siigo's sandbox
before you touch your real books.

## What you need

- A **Siigo Nube** company, and access to its **portal de clientes** as the
  administrator. Siigo does not charge for the API itself. Ask Siigo how many
  documents your plan allows a month before you load hundreds through it.
- Node.js 20 or later, if you install from the terminal.

## 1. Try it in the sandbox first

Siigo gives every company that asks for API access the same **sandbox**: a
test company shared by all integrators, with its own API user,
`sandbox@siigoapi.com`. It is where you see the connector work without
writing to your books.

1. Write to Siigo's API support, `soporteapi@siigo.com`, and ask for API
   access. Their answer includes the sandbox credential (API user and access
   key) and the documentation.
2. Keep in mind what the sandbox is: **other companies see and change
   everything in it.** Put nothing real there: no real customers, suppliers,
   names or amounts.
3. If the sandbox key stops working, Siigo rotated it. In the sandbox's Siigo
   Nube, the key can be **copied** from "Mi credencial API". **Never press
   "Generar"** there: it replaces the key for every company that shares the
   sandbox.
4. Electronic documents in the sandbox never reach "Accepted": the test DIAN
   leaves them pending or rejected. Issuing works; acceptance is something you
   only see in production.

## 2. Get your company's credential

In your company's portal de clientes, generate the API credential:
<https://siigonube.portaldeclientes.siigo.com/generar-credenciales-api/>. You
get:

- the **API user**, usually the email of Siigo Nube's administrator;
- the **access key**.

Treat the key like a password. Two things invalidate it: generating a new one,
and **changing the administrator's email in Siigo Nube**. If the connector
suddenly cannot sign in, check those first.

## 3. Install

```bash
/plugin marketplace add pappcorn/universe
/plugin install siigo-mcp@pappcorn-plugins
```

The plugin asks for three things:

| Prompt               | What to type                                                   |
| -------------------- | -------------------------------------------------------------- |
| Environment          | `sandbox` while you try it; `production` for your real company |
| Siigo API user       | The API user                                                   |
| Siigo API access key | The access key (kept in your OS keychain)                      |

**The environment is not a formality.** Siigo uses the same address for the
sandbox and for real companies, so the connector cannot tell them apart by
itself. It refuses to start if you declare `sandbox` with a real company's
credential, or `production` with the sandbox's. Every write the assistant
makes has to name the environment too.

Prefer a file? Leave the prompts empty and write
`~/.config/pappcorn/siigo-mcp/credentials.json` (mode 600):

```json
{
  "environment": "sandbox",
  "username": "sandbox@siigoapi.com",
  "access_key": "…"
}
```

To keep a sandbox and a production company side by side, install the server
twice by hand ([install.md](install.md)), each with its own
`SIIGO_MCP_CREDENTIALS` file.

## 4. First steps

Start a new session and ask your assistant to:

1. **"Check the Siigo connection"** → `siigo_whoami` names the environment and
   the API user.
2. **"List the purchase document types"** → `siigo_catalog`. Every id a
   document needs (document type, taxes, payment types, cost centers, sellers)
   belongs to your company. The sandbox's ids are not yours; read them again
   when you move to production.
3. **"Find the supplier with NIT …"** → `siigo_find_party`, without the check
   digit.
4. **"Create this purchase in Siigo"** with a supplier invoice in hand. The
   assistant shows you a preview first; nothing is written until you say yes.

## 5. Moving to production

1. Reinstall (or edit the plugin's settings) with `production` and your
   company's credential.
2. Read the catalogs again: document types, taxes, payment types, cost
   centers. Ids never carry over from the sandbox.
3. Make the first documents one at a time, and look at each in Siigo Nube
   before loading a batch.
4. In a batch, give every document a `reference` (the row or file it comes
   from). The connector refuses a second document with the same reference, so
   re-running a half-finished batch does not create anything twice.

## If something goes wrong

- **"OUTCOME UNKNOWN"**: a write got no answer. The document may exist. The
  connector blocks that document until you check Siigo Nube and record what you
  found: `pappcorn-siigo ledger settle <attempt> --created <id>` or
  `--not-created` (see the [connector's README](../packages/siigo-mcp/README.md#duplicates)).
- **`invalid_partner_id`**: not something you configure; the connector always
  sends the right value. Report it as a bug.
- **Your API user got blocked**: Siigo blocks an API user for a while when more
  than 80% of its requests in seven days are errors. Siigo emails the
  administrator. The connector checks what it can before sending, to keep that
  ratio low.
- **Siigo's own help**: `soporteapi@siigo.com` for the API, the portal de
  clientes for Siigo Nube itself. Documentation:
  <https://developers.siigolatam.com/docs/siigoapi/>.
