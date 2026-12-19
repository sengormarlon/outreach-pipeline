const express = require('express');
const nodemailer = require('nodemailer');
const Imap = require('imap');
const path = require('path');
require('dotenv').config();

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname)));

const PORT = process.env.PORT || 3847;

const SMTP_HOST = 'smtp.ionos.de';
const SMTP_PORT = 587;
const IMAP_HOST = 'imap.ionos.de';
const IMAP_PORT = 993;

function getCredentials(email) {
  const key = email.split('@')[0].toUpperCase();
  const pass = process.env[`SMTP_${key}`];
  if (!pass) return null;
  return { user: email, pass };
}

function appendToSent(email, password, rawMessage) {
  return new Promise((resolve, reject) => {
    const imap = new Imap({
      user: email,
      password: password,
      host: IMAP_HOST,
      port: IMAP_PORT,
      tls: true,
      tlsOptions: { servername: IMAP_HOST },
    });

    imap.once('ready', () => {
      const sentFolders = ['Sent', 'INBOX.Sent', 'Gesendete Objekte', 'Gesendet'];
      let folderFound = false;

      imap.getBoxes((err, boxes) => {
        if (err) {
          imap.end();
          return resolve();
        }

        let targetFolder = 'Sent';
        const flatNames = Object.keys(boxes);
        for (const name of sentFolders) {
          if (flatNames.includes(name)) { targetFolder = name; folderFound = true; break; }
        }
        for (const name of flatNames) {
          if (name.toLowerCase().includes('sent') || name.toLowerCase().includes('gesendet')) {
            targetFolder = name; folderFound = true; break;
          }
        }

        imap.append(rawMessage, { mailbox: targetFolder, flags: ['\\Seen'] }, (appendErr) => {
          imap.end();
          if (appendErr) {
            console.log('IMAP append warning:', appendErr.message, '— email was still sent');
            resolve();
          } else {
            console.log(`Saved to "${targetFolder}" folder`);
            resolve();
          }
        });
      });
    });

    imap.once('error', (err) => {
      console.log('IMAP warning:', err.message, '— email was still sent');
      resolve();
    });

    imap.connect();
  });
}

app.get('/api/status', (req, res) => {
  const configured = [];
  const accountEmails = [
    'patricia@b2b-erklaervideo.de', 'vinarose@b2b-erklaervideo.de',
    'jhon@b2b-erklaervideo.de', 'leslie@b2b-erklaervideo.de',
    'zara@b2b-erklaervideo.de', 'sengor@b2b-erklaervideo.de',
  ];
  for (const email of accountEmails) {
    if (getCredentials(email)) configured.push(email);
  }
  res.json({ ok: true, configured });
});

app.post('/api/send', async (req, res) => {
  const { from, to, subject, html, text, senderName } = req.body;

  if (!from || !to || !subject || (!html && !text)) {
    return res.status(400).json({ error: 'Fehlende Felder: from, to, subject, html/text' });
  }

  const creds = getCredentials(from);
  if (!creds) {
    return res.status(400).json({ error: `Kein Passwort für ${from} konfiguriert. Bitte in .env eintragen: SMTP_${from.split('@')[0].toUpperCase()}=dein_passwort` });
  }

  try {
    const transporter = nodemailer.createTransport({
      host: SMTP_HOST,
      port: SMTP_PORT,
      secure: false,
      auth: creds,
      tls: { rejectUnauthorized: true },
    });

    const mailOptions = {
      from: senderName ? `"${senderName}" <${from}>` : from,
      to,
      subject,
      text: text || '',
      html: html || undefined,
    };

    const info = await transporter.sendMail(mailOptions);
    console.log(`✓ Email sent: ${from} → ${to} (${info.messageId})`);

    if (info.envelope) {
      try {
        const rawMsg = [
          `From: ${mailOptions.from}`,
          `To: ${to}`,
          `Subject: ${subject}`,
          `Message-ID: ${info.messageId}`,
          `Date: ${new Date().toUTCString()}`,
          `MIME-Version: 1.0`,
          `Content-Type: text/html; charset=UTF-8`,
          '',
          html || text,
        ].join('\r\n');

        await appendToSent(from, creds.pass, rawMsg);
      } catch (imapErr) {
        console.log('IMAP save warning:', imapErr.message);
      }
    }

    res.json({ ok: true, messageId: info.messageId });
  } catch (err) {
    console.error('Send error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/test', async (req, res) => {
  const { email } = req.body;
  const creds = getCredentials(email);
  if (!creds) {
    return res.status(400).json({ error: `Kein Passwort für ${email}` });
  }

  try {
    const transporter = nodemailer.createTransport({
      host: SMTP_HOST, port: SMTP_PORT, secure: false,
      auth: creds, tls: { rejectUnauthorized: true },
    });
    await transporter.verify();
    res.json({ ok: true, message: `SMTP-Verbindung für ${email} erfolgreich` });
  } catch (err) {
    res.status(500).json({ error: `SMTP-Fehler: ${err.message}` });
  }
});

app.listen(PORT, () => {
  console.log(`\n  Outreach Pipeline Server läuft auf http://localhost:${PORT}\n`);
  console.log(`  Öffne http://localhost:${PORT} im Browser\n`);
});
