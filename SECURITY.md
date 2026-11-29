# Security and privacy

To-Do Pro keeps your tasks private. This page says in plain words what protects your data, what the app can and cannot see, and how to report a problem.

## What protects your data

- **Only you can read your tasks, photos and settings.** The database rules (`firestore.rules`) check your sign-in on every read and write. A shared task can be read only by the people you added to it.
- **Passwords are never seen by the app.** Sign-in is handled by Firebase Authentication. Passwords are stored by Google, not in this project.
- **Friend codes cannot be listed.** Nobody can browse all users, groups or invite links. A code must be known to be used, and you can turn a group invite off at any time.
- **Notification buttons are signed.** The "Done" and "Snooze" buttons on a reminder only work with a signature the server made for that one task.
- **No outside tracking.** Visitor statistics use a cookie-free counter and respect Do Not Track. Task text is never sent.
- **Signing out clears the tasks stored in that browser.**
- **The page refuses to run inside another site's frame**, so it cannot be covered by a fake page to trick a click.

## What the app and its servers can see

- Your tasks, notes and photos are stored in your own Firebase account space, so the project owner can technically read the database. The owner does not use it for anything other than running the app.
- A reminder sends the task title through Cloudflare (the reminder worker) and Google's push service so a notification can reach your phone.
- Shared tasks, comments and notices are visible to the people they were shared with.

## Good habits for people who use the app

- Use a password that you do not use anywhere else (at least 8 characters).
- Install the app only from the real address, and check the address before you sign in.
- Remove a person from a shared task or group when you no longer want them to see it.

## For the person who runs the project

- Publish `firestore.rules` after every update that changes it.
- Keep the Firebase web API key restricted to the app's website (Google Cloud Console, Credentials).
- Give the reminder worker's service account only the roles it needs (Cloud Datastore User and Firebase Cloud Messaging API Admin), not Owner or Editor.
- Consider Firebase App Check (reCAPTCHA) to stop other programs from calling the database as if they were the app.
- Never put a service account key or a password in the repository.

## Report a problem

Please do not post a security problem in a public issue. Send it privately through the contact details on the developer's GitHub profile (https://github.com/abdurrahmancce). Include what you saw and how to repeat it. You will get a reply and, if the problem is real, a fix.
