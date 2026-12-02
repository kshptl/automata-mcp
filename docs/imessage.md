# iMessage connections

Self-hosted Automata can read text from approved chats on a Mac that is signed into Messages. It reads recent history on demand and uses Automata’s usual connector tokens and per-token chat and tool permissions.

## Configure the Mac source

On an Apple Silicon Mac, install [imsg](https://github.com/openclaw/imsg) with Homebrew. This connector uses imsg 0.21.1 at `/opt/homebrew/bin/imsg`, the Mac’s built-in SQLite CLI, and SSH. Grant Full Disk Access to the process that launches imsg through SSH. On the Automata host, make the SSH identity and verified known-host entry available to the account running Automata. The deployment needs `/usr/bin/ssh` and network access to the Mac. If you run Automata in a container, those prerequisites must be available inside it.

Choose the owning organization’s ID from the app database (`app.organizations.id`). On the Mac, run `/opt/homebrew/bin/imsg chats --limit 100 --json` to find the conversation IDs and GUIDs you want to expose. Store the mapping in a private, operator-writable absolute path on the Automata host:

```json
{
  "orgId": "replace-with-automata-organization-id",
  "sourceId": "948689c0-5e7a-4904-b671-5a7cada2d991",
  "sshTarget": "mac-user@mac.example.net",
  "sshHostKeyAlias": "mac",
  "sshIdentityFile": "/absolute/path/to/private-key",
  "chats": [
    { "name": "My self-chat", "id": 42, "guid": "any;-;example@example.net" }
  ]
}
```

Use a fresh UUID for `sourceId`. Keep it stable for the same Messages source so token chat scopes continue to match. Use a new UUID for a different account or Mac. Keep the source file private because GUIDs can contain phone numbers and email addresses. The service account needs read access to the file. Enable batch-mode SSH and confirm the Mac’s verified key matches the specified host alias before setting `NUXT_IMESSAGE_CONFIG_PATH` to the file and restarting Automata. The connector requires only the read-only imsg methods. An SSH key that can run arbitrary commands still grants normal access to the Mac account and should be protected accordingly.

## Connect and scope

In Automata, sign in as an administrator of the configured organization, choose **Add a connection**, select **iMessage**, and click **Connect iMessage**. Use the connection’s Tokens panel to mint a token for selected chats or all chats in the source file. The source file’s allowlist applies even to tokens with all chat permissions. Use the token at the usual Automata MCP endpoint. Removing a chat from the source file applies on the next call. Removing the connection revokes its tokens.

One source can be registered per deployment. A database restore can change a chat’s row ID, so verify both the ID and GUID on the Mac before updating it. Reads and searches cover bounded recent windows, up to 50 and 100 rows respectively. A mixed chat’s carrier messages are omitted, so a window can return fewer iMessages than requested.
