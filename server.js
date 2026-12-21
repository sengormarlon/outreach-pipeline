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

app.post('/api/open-mail', async (req, res) => {
  const { to, subject, body, htmlBody, fromName, fromEmail } = req.body;
  if (!to || !subject) return res.status(400).json({ error: 'to und subject nötig' });
  const { execFile } = require('child_process');
  const escAS = s => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '');
  const senderFirst = (fromName || '').split(' ')[0];
  const useHTML = !!htmlBody;
  const contentProp = useHTML
    ? `set html content of newMsg to "${escAS(htmlBody.trim())}"`
    : `-- plain text fallback`;
  const script = `
tell application "Mail"
  set newMsg to make new outgoing message with properties {subject:"${escAS(subject)}", ${useHTML ? '' : `content:"${escAS((body || '').trim())}",`} visible:true}
  ${contentProp}
  tell newMsg
    make new to recipient at end of to recipients with properties {address:"${escAS(to)}"}
    ${fromEmail ? `set sender to "${escAS(fromName || '')} <${escAS(fromEmail)}>"` : ''}
  end tell
  -- Auto-select signature for this sender account
  try
    set senderEmail to "${escAS(fromEmail || '')}"
    set senderFirst to "${escAS(senderFirst)}"
    set allSigs to every signature
    -- Try matching signature by sender first name
    repeat with sig in allSigs
      set sigName to name of sig
      if sigName contains senderFirst and length of senderFirst > 2 then
        set message signature of newMsg to sig
        exit repeat
      end if
    end repeat
    -- If no match by name, try matching by sender email in signature content
    if message signature of newMsg is missing value then
      repeat with sig in allSigs
        set sigContent to content of sig
        if sigContent contains senderEmail then
          set message signature of newMsg to sig
          exit repeat
        end if
      end repeat
    end if
  end try
  activate
end tell`;
  execFile('osascript', ['-e', script], { timeout: 5000 }, (err) => {
    if (err) {
      console.log('AppleScript error:', err.message);
      return res.status(500).json({ error: err.message });
    }
    res.json({ ok: true });
  });
});

app.post('/api/research', async (req, res) => {
  const { company, website, firstName, lastName } = req.body;
  if (!company && !website && !firstName) {
    return res.status(400).json({ error: 'company, website oder name nötig' });
  }

  const result = { category: 'b2b', companyName: company || '', website: website || '', description: '' };

  // IT = builds/sells software, tech products, SaaS, AI tools, platforms
  const itNameWords = ['software','saas','tech','cloud','cyber','hosting','devops','app','code','iot','automat'];
  const itPageWords = ['software','saas','cloud','api','developer','sdk','github','deploy','app store','download','sign up','free trial','demo','pricing','integration','plugin','dashboard','analytics','machine learning','artificial intelligence','deep learning','neural','algorithm','kubernetes','docker','microservice','devops','repository','open source','source code','iot','internet of things','smart home','sensor','automation','connected','embedded'];
  // Special = industries that need MANUAL review (energy, medical, finance, insurance, legal, etc.)
  const specialWords = ['energy','energie','solar','wind','strom','power','grid','photovoltai','medical','medizin','health','pharma','klinik','hospital','biotech','medtech','pflege','insurance','versicherung','finanz','finance','banking','bank','immobili','real estate','bau','construction','logistik','transport','shipping','agrar','food','lebensmittel','chemie','chemical','automotive','fahrzeug','maschinenbau','werkstoff','stahl','metall','elektro','wasser','umwelt','recycl','steuer','tax','kanzlei','recht','legal','anwalt'];
  // B2B General = consulting, agency, marketing, training, services
  const b2bNameWords = ['consulting','consult','beratung','berater','agentur','agency','marketing','vertrieb','personal','recruiting','training','coaching','kommunikation','kreativ','creative','media','medien','event','messe','werbung','dienstleist'];

  let pageText = '';
  let pageTitle = '';
  let pageDesc = '';

  // Step 1: Fetch the company website
  let urlToFetch = website || '';
  if (!urlToFetch && company) {
    urlToFetch = company.toLowerCase().replace(/[^a-z0-9]/g, '') + '.de';
  }
  if (urlToFetch && !urlToFetch.startsWith('http')) urlToFetch = 'https://' + urlToFetch;

  if (urlToFetch) {
    try {
      const https = require('https');
      const http2 = require('http');
      const fetchPage = (url, redirects = 0) => new Promise((resolve) => {
        if (redirects > 3) return resolve('');
        const mod = url.startsWith('https') ? https : http2;
        const r = mod.get(url, { timeout: 5000, headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36' } }, (resp) => {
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
        r.on('error', () => resolve(''));
        r.on('timeout', () => { r.destroy(); resolve(''); });
      });

      console.log(`Research: Fetching ${urlToFetch}...`);
      const html = await fetchPage(urlToFetch);
      console.log(`Research: Got ${html.length} bytes from ${urlToFetch}`);
      if (html) {
        const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        const metaDesc = html.match(/<meta[^>]*name=["']description["'][^>]*content=["']([\s\S]*?)["']/i);
        const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
        const bodyClean = html.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 8000);

        pageTitle = titleMatch ? titleMatch[1].trim() : '';
        pageDesc = metaDesc ? metaDesc[1].trim() : '';
        pageText = [pageTitle, pageDesc, h1Match ? h1Match[1] : '', bodyClean].join(' ').toLowerCase();

        result.description = pageDesc || pageTitle;
        result.website = urlToFetch.replace(/^https?:\/\//, '').replace(/\/$/, '');
      }
    } catch (e) {
      console.log('Research fetch error:', e.message);
    }
  }

  // Step 2: Determine category
  const nameText = ((company || '') + ' ' + (website || '')).toLowerCase();
  const matchedKeywords = [];

  // Priority 1: Company name contains clear B2B indicator
  let decided = false;
  for (const w of b2bNameWords) {
    if (nameText.includes(w)) { result.category = 'b2b'; matchedKeywords.push(w + ' (Firmenname)'); decided = true; break; }
  }
  // Priority 2: Company name contains special industry
  if (!decided) {
    for (const w of specialWords) {
      if (nameText.includes(w)) { result.category = 'special'; matchedKeywords.push(w + ' (Firmenname)'); decided = true; break; }
    }
  }
  // Priority 3: Company name contains IT indicator
  if (!decided) {
    for (const w of itNameWords) {
      if (nameText.includes(w)) { result.category = 'it'; matchedKeywords.push(w + ' (Firmenname)'); decided = true; break; }
    }
  }
  // Priority 4: Analyze the actual website content
  if (!decided && pageText) {
    // Count matches in each category from website text
    let itScore = 0, specialScore = 0, b2bScore = 0;
    const itMatched = [], specialMatched = [], b2bMatched = [];
    for (const w of itPageWords) { if (pageText.includes(w)) { itScore++; if (itMatched.length < 3) itMatched.push(w); } }
    for (const w of specialWords) { if (pageText.includes(w)) { specialScore++; if (specialMatched.length < 3) specialMatched.push(w); } }
    for (const w of b2bNameWords) { if (pageText.includes(w)) { b2bScore++; if (b2bMatched.length < 3) b2bMatched.push(w); } }

    // IT wins if it has >= 2 keywords AND more than special
    // Special only wins if it clearly dominates (more matches than IT, at least 2)
    if (itScore >= 2 && itScore >= specialScore) {
      result.category = 'it'; matchedKeywords.push(...itMatched.map(w => w + ' (Website)'));
    } else if (itScore >= 1 && specialScore === 0) {
      result.category = 'it'; matchedKeywords.push(...itMatched.map(w => w + ' (Website)'));
    } else if (specialScore >= 2 && specialScore > itScore) {
      result.category = 'special'; matchedKeywords.push(...specialMatched.map(w => w + ' (Website)'));
    } else if (specialScore > 0 && itScore === 0 && b2bScore === 0) {
      result.category = 'special'; matchedKeywords.push(...specialMatched.map(w => w + ' (Website)'));
    } else if (b2bScore > 0) {
      result.category = 'b2b'; matchedKeywords.push(...b2bMatched.map(w => w + ' (Website)'));
    }
  }

  result.matchedKeywords = matchedKeywords.slice(0, 5);
  result.sourceAnalyzed = pageText.length > 0;
  if (pageTitle) result.pageTitle = pageTitle;
  if (pageDesc) result.pageDescription = pageDesc;
  result.fetchedUrl = urlToFetch || '';

  const catLabel = result.category === 'it' ? 'IT/Software' : result.category === 'special' ? 'Spezialbranche' : 'B2B General';
  const source = decided ? 'Firmenname' : pageText ? 'Website (' + (pageText.length) + ' Zeichen)' : 'Standard';
  console.log(`Research: "${company || ''}" / ${website || urlToFetch || '?'} → ${catLabel} [${source}] Keywords: ${matchedKeywords.join(', ') || 'keine'}`);
  if (pageTitle) console.log(`  Title: ${pageTitle}`);
  if (pageDesc) console.log(`  Desc: ${pageDesc.substring(0, 120)}`);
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
