# Endorsement Desk: installation

Needs: the Linux server where n8n runs, with Docker and Docker Compose, and about 300 MB of free memory.

## 1. Copy the files and create the settings
```
unzip endorsement-app.zip && cd endorsement-app
sh setup.sh
```
Answer four questions. Keep the token it prints for step 2.

**Back up the `.env` file somewhere safe and private.** `SECRET_KEY` unlocks the stored mail passwords. If it is lost, every user must reconnect their mailbox.

## 2. Import the n8n workflow
1. New workflow, then **Import, From file**: `n8n/endorsement-reader-n8n.json`.
2. **Mail From App**: create a **Header Auth** credential. Name `x-endorsement-token`, value = the token.
3. **Ask Gemini**: select your Google Gemini credential.
4. **Publish**.

## 3. Start the app
```
sudo docker compose up -d --build
curl http://127.0.0.1:8090/health
```
The second command should answer `ok`.

## 4. Give it an https address
Nginx already runs on this server. These commands add one new site and do not change your other sites:
```
sudo cp nginx-endorse.conf /etc/nginx/sites-available/endorse
sudo ln -s /etc/nginx/sites-available/endorse /etc/nginx/sites-enabled/endorse
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d endorse.13-206-141-184.sslip.io --redirect
```
If `nginx -t` shows an error, stop there: Nginx keeps running with the old settings. To undo, run `sudo rm /etc/nginx/sites-enabled/endorse`.

Mail passwords are typed in this app, so do not use it before the last command has worked.

## 5. First login
1. Open the address and create an account with the **admin email** from step 1. It is approved automatically.
2. Log in and scan the QR code with an authenticator app.
3. Other people sign up themselves. Approve them under **Admin**.

## Looking after it
| Task | Command |
|---|---|
| See messages | `sudo docker compose logs --tail 50` |
| Restart after changing `.env` | `sudo docker compose up -d` |
| Install a new version | see "Updating" below |
| The only admin lost their phone | `sudo docker compose exec app node server/reset-2fa.js name@shareindia.co.in` |

A backup is made every day inside the app's storage and kept for 14 days. Copy it off the server regularly:
```
sudo docker cp endorsement-app:/data/backups ./endorsement-backups
```
Never run `docker compose down -v`: `-v` can delete all data.

## Updating to a new version
Accounts, mailboxes and cases are kept.
```
cp endorsement-app/.env ~/endorsement-env-backup
unzip -o endorsement-app.zip
cd endorsement-app && sudo docker compose up -d --build
```
If the file in `n8n/` changed, also import it again as a new workflow, select both credentials as in step 2, unpublish the old workflow and publish the new one. Mails wait in the app meanwhile.

The workflow does not store its runs, because they contain mail text. To look into a problem, set **Save failed production executions** to **Save** in the workflow settings for a short time, then turn it off again.

The zip never contains a `.env` file, so yours stays in place. Refresh the browser with Ctrl+Shift+R afterwards.

