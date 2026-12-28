# Prompt: old conversations with Flo, and an easier way to ask

Owner, 28 Dec: people must be able to open their old chats, as in other systems. This is for **AI #3**, after search
(#2026). Up to three pull requests, in this order. `AGENTS.md` holds for everything.

## How it is now

- The chat is only in the memory of the browser tab (`src/components/intelligence/floChatSession.ts`). After a reload it is gone.
- The server can already keep messages (`src/server/services/conversationStore.ts`: one row of messages for each person in each set of
  books, 365 days, secrets removed). It does so only when a person turned on Flo's **memory** (`FloMemorySettings.tsx`), which is off.
  It has no separate chats, no names and no search.

## Decided by the owner (28 Dec)

- **Old chats are kept by default, for 365 days.** Then they are deleted.
- **Only the person who wrote them sees them**, in these books. Not the owner of the books, not an accountant, not another member.
- The person can turn keeping off, delete one chat, and delete all.
- **Keeping and using are two different switches.** Flo does *not* read old chats to answer a new question unless the person turns
  memory on. That switch stays off, as today.

## 1. The list of old chats

- In the Flo window: a list of old chats (newest first, by day), **New chat**, open, go on writing, rename, search in my chats, delete
  with a question first. A chat gets its name from the first question, without an AI call.
- Going on in an old chat gives Flo the messages of **that** chat only. Amounts are read again from the books, never from the chat.
  An old answer shows its date, and an old draft or button in it works only if the server still accepts it.
- The first time, one calm line says: chats are kept 365 days, only you see them, with a link to turn it off. No window that must be closed.
- Turned off means: nothing new is saved. Ask whether the old ones are deleted too.
- Use the store that exists; no second one. Messages already saved for people with memory on must stay, as one older chat. A person who
  turned memory off keeps it off for *using*.
- Server: every read, change and delete names the books **and** the person. Someone removed from the books cannot read them. Test: another
  member, the owner, another set of books, a removed person, an API key and a connected app all get nothing. Two tabs writing at once
  lose nothing. Deleting while an answer is being written does not bring the chat back. Secrets are removed before saving.
- Export, account deletion and deletion of the books include the chats, as they do now. The 365 days must also hold for a person who
  never comes back (today old messages are deleted only when that person's memory is next read).
- The page in the app and the privacy text that say what is kept must say this too.

## 2. An easier way to ask

- On a computer Flo opens as a **panel at the side**, and the page stays usable beside it. On a phone it fills the screen. Closing and
  opening again shows the same chat.
- An empty chat shows one large box "Ask anything about your books" and three or four examples that fit the page where the person is.
- The cost of an answer and the name of the model are never shown to a customer (SF-59 in #1620).

## 3. Guests can see what Flo does

- Now a guest only sees "Sign in". Show one fixed, written example with the sample books: a question, the answer with its figures (equal to
  the report), and a prepared draft that cannot be recorded. It is marked as an example. No AI call, no credits, nothing sent to a server.

## What each pull request must show

Pictures at 390 and 1280 px, light and dark, English and Hebrew. Keyboard only. The browser tests for guest and signed in. Time to open the list with
500 chats. Under "Needs independent audit": who can read a chat, and what is deleted when. Say it if there is a database update; it is applied
only after the merge, by the owner's word. Do not copy the look or the words of another product.
