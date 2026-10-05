# Connecting Google (Gmail and Google Chat)

Weftotum talks to Google through Google's official remote MCP servers:

| Product | MCP server | Weftotum status |
| --- | --- | --- |
| Gmail | `https://gmailmcp.googleapis.com/mcp/v1` | connect and sync |
| Google Chat | `https://chatmcp.googleapis.com/mcp/v1` | connect and sync; Google Workspace accounts only |
| Google Calendar | `https://calendarmcp.googleapis.com/mcp/v1` | connect; read through the Calendar API for the strip |
| Google Messages | none | no API; planned via a phone companion |

Google's servers need your own Google Cloud project and OAuth client. Google does not support the
dynamic client registration that generic MCP sign-in uses, so Weftotum runs Google sign-in itself and
sends the resulting access token to Google's MCP server.

## One-time setup in Google Cloud

1. **Create or pick a project** in the Google Cloud console.
2. **Enable the APIs and MCP services:**

   ```sh
   gcloud services enable \
     gmail.googleapis.com gmailmcp.googleapis.com \
     chat.googleapis.com chatmcp.googleapis.com \
     calendar-json.googleapis.com calendarmcp.googleapis.com \
     people.googleapis.com drive.googleapis.com \
     --project=PROJECT_ID
   ```

3. **Configure the consent screen** (Google Auth Platform, Branding). Choose **External** unless every
   account is in one Workspace organisation. Leave publishing status as **Testing**.
4. **Add test users** (Audience): every Google account you will connect. All five Gmail accounts go here.
5. **Add scopes** (Data Access):
   - Gmail: `gmail.readonly`, `gmail.compose`
   - Chat: `chat.spaces.readonly`, `chat.memberships.readonly`, `chat.messages.readonly`,
     `chat.messages.create`, `chat.users.readstate`
   - Calendar: `calendar.readonly`
   - Identity: `openid`, `email`, `profile`
6. **Create an OAuth client** (Clients, Create client): type **Web application**. Authorised redirect URI:

   ```
   http://localhost:4017/api/setup/google/callback
   ```

7. **Google Chat only:** in the Google Chat API settings, configure a Chat app (name, avatar URL,
   description) and turn interactive features off. Chat only works for Google Workspace accounts.
8. **Put the client in `.env`** at the repo root:

   ```sh
   GOOGLE_CLIENT_ID=...apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=...
   ANTHROPIC_API_KEY=...        # so Sync now can extract commitments
   ```

   Then restart the API.

## Connecting accounts

On the Setup page, use **Sign in with Google** next to Gmail. Pick the account in Google's chooser.
Each account becomes its own connection, named by its email. Use **Add another account** for the rest.
Signing in again with an account that is already connected refreshes it instead of duplicating it.

**Sync now** reads threads from the last two days on the first run, then everything since the last
sync, skipping Promotions and Social. Commitments it finds appear on the task list as proposals.

## Things to know

- **Gmail and Chat MCP need Google's Developer Preview Program.** Until the project is enrolled,
  Google's Gmail and Chat MCP servers refuse their tools. With `GMAIL_INGEST=auto` and
  `CHAT_INGEST=auto` (the defaults), sync then reads the same data through the regular Gmail and Chat
  APIs with the same read-only scopes, and switches back to MCP by itself once enrollment is approved. Apply at https://developers.google.com/workspace/preview with a
  Workspace account and the project number.

- **Seven-day sign-ins.** While the consent screen is External and in Testing, Google expires refresh
  tokens after seven days. The connection then shows an error and a **Sign in again** button.
  Publishing the app removes the limit, but Gmail's scopes are restricted and need Google's verification.
- **Scopes include drafting and sending.** Google's servers expose `create_draft` and Chat
  `send_message`. Every tool starts at "Ask me first", so no agent can use them without your approval.
- **Promotions and Social are skipped** to save model calls. Change the query in the Gmail adapter in
  `packages/mcp` if you want them.
