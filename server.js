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

app.post('/api/research', async (req, res) => {
  const { company, website, firstName, lastName } = req.body;
  if (!company && !website && !firstName) {
    return res.status(400).json({ error: 'company, website oder name nötig' });
  }

  const result = { category: 'b2b', companyName: company || '', website: website || '', description: '' };
  const b2bWords = ['consulting','consult','beratung','berater','agentur','agency','marketing','vertrieb','personal','hr','recruiting','training','coaching','management','strategie','strategy','kommunikation','design','kreativ','creative','media','medien','event','messe','werbung','dienstleist'];
  const specialWords = ['energy','energie','solar','wind','strom','power','grid','medical','medizin','health','pharma','klinik','hospital','biotech','medtech','pflege','insurance','versicherung','finanz','finance','bank','immobili','real estate','bau','construction','logistik','transport','shipping','agrar','food','lebensmittel','chemie','chemical','automotive','fahrzeug','maschinenbau','werkstoff','stahl','metall','elektro','wasser','umwelt','recycl','steuer','tax','audit','kanzlei','recht','legal','anwalt','notar'];
  const itWords = ['software','tech','digital','cloud','data','cyber','saas','artificial','code','developer','hosting','platform','automat','robot','iot','intelligence','computing','machine learning','analytics'];

  let pageText = '';

  // Step 1: Try to fetch website
  let urlToFetch = website || (company ? company.toLowerCase().replace(/\s+/g, '') + '.de' : '');
  if (urlToFetch && !urlToFetch.startsWith('http')) urlToFetch = 'https://' + urlToFetch;

  if (urlToFetch) {
    try {
      const https = require('https');
      const http = require('http');
      const fetchPage = (url, redirects = 0) => new Promise((resolve, reject) => {
        if (redirects > 3) return resolve('');
        const mod = url.startsWith('https') ? https : http;
        const req = mod.get(url, { timeout: 8000, headers: { 'User-Agent': 'Mozilla/5.0' } }, (resp) => {
          if (resp.statusCode >= 300 && resp.statusCode < 400 && resp.headers.location) {
            let loc = resp.headers.location;
            if (loc.startsWith('/')) loc = new URL(url).origin + loc;
            return resolve(fetchPage(loc, redirects + 1));
          }
          let body = '';
          resp.setEncoding('utf8');
          resp.on('data', c => { body += c; if (body.length > 200000) resp.destroy(); });
          resp.on('end', () => resolve(body));
          resp.on('error', () => resolve(''));
        });
        req.on('error', () => resolve(''));
        req.on('timeout', () => { req.destroy(); resolve(''); });
      });

      const html = await fetchPage(urlToFetch);
      if (html) {
        const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        const metaDesc = html.match(/<meta[^>]*name=["']description["'][^>]*content=["']([\s\S]*?)["']/i);
        const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
        const bodyText = html.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 5000);

        pageText = [
          titleMatch ? titleMatch[1] : '',
          metaDesc ? metaDesc[1] : '',
          h1Match ? h1Match[1] : '',
          bodyText
        ].join(' ').toLowerCase();

        if (titleMatch) result.description = titleMatch[1].trim();
        if (metaDesc) result.description = metaDesc[1].trim();
        result.website = urlToFetch.replace(/^https?:\/\//, '').replace(/\/$/, '');
      }
    } catch (e) {
      console.log('Research fetch error:', e.message);
    }
  }

  // Step 2: Check company name/domain first (strongest signal)
  const nameText = ((company || '') + ' ' + (website || '')).toLowerCase();
  let nameCategory = '';
  const matchedKeywords = [];
  for (const w of b2bWords) { if (nameText.includes(w)) { nameCategory = 'b2b'; matchedKeywords.push(w); break; } }
  if (!nameCategory) { for (const w of specialWords) { if (nameText.includes(w)) { nameCategory = 'special'; matchedKeywords.push(w); break; } } }
  if (!nameCategory) { for (const w of itWords) { if (nameText.includes(w)) { nameCategory = 'it'; matchedKeywords.push(w); break; } } }

  if (nameCategory) {
    result.category = nameCategory;
  } else if (pageText) {
    // Step 3: Analyze website content only if company name gave no signal
    for (const w of b2bWords) { if (pageText.includes(w)) { result.category = 'b2b'; matchedKeywords.push(w); break; } }
    if (matchedKeywords.length === 0) {
      let specialScore = 0, itScore = 0;
      for (const w of specialWords) { if (pageText.includes(w)) { specialScore++; matchedKeywords.push(w); } }
      for (const w of itWords) { if (pageText.includes(w)) { itScore++; } }
      if (specialScore > 0 && specialScore >= itScore) result.category = 'special';
      else if (itScore > 0) result.category = 'it';
    }
  }

  result.matchedKeywords = matchedKeywords.slice(0, 5);
  result.sourceAnalyzed = pageText.length > 0;

  console.log(`Research: ${company || website} → ${result.category} [${nameCategory ? 'name' : pageText ? 'website' : 'default'}] (${matchedKeywords.join(', ') || 'none'})`);
  res.json(result);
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
