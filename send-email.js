const nodemailer = require('nodemailer');
const fs = require('fs');
const path = require('path');

// IONOS SMTP Configuration
const SMTP_HOST = 'smtp.ionos.de';
const SMTP_PORT = 587;

// Account configurations matching the tool's accounts
const ACCOUNTS = {
  'acc1': { name: 'Patricia Petalio', email: 'patricia@b2b-erklaervideo.de' },
  'acc2': { name: 'Vinarose Medina', email: 'vinarose@b2b-erklaervideo.de' },
  'acc3': { name: 'Jhon', email: 'jhon@b2b-erklaervideo.de' },
  'acc4': { name: 'Leslie Marie', email: 'leslie@b2b-erklaervideo.de' },
  'acc5': { name: 'Zara Frias', email: 'zara@b2b-erklaervideo.de' },
  'acc6': { name: 'Sengor Marlon Souaga', email: 'sengor@b2b-erklaervideo.de' },
};

async function createTransport(accountEmail, password) {
  return nodemailer.createTransport({
    host: SMTP_HOST,
    port: SMTP_PORT,
    secure: false,
    auth: { user: accountEmail, pass: password },
    tls: { rejectUnauthorized: true },
  });
}

async function sendEmail({ from, to, subject, text, html }) {
  const password = process.env[`SMTP_PASS_${from.split('@')[0].toUpperCase()}`];
  if (!password) {
    throw new Error(`No SMTP password found for ${from}. Set SMTP_PASS_${from.split('@')[0].toUpperCase()}`);
  }

  const transporter = await createTransport(from, password);

  const result = await transporter.sendMail({
    from: `"${ACCOUNTS[Object.keys(ACCOUNTS).find(k => ACCOUNTS[k].email === from)]?.name || ''}" <${from}>`,
    to,
    subject,
    text,
    html,
  });

  console.log(`Email sent to ${to} from ${from}: ${result.messageId}`);
  return result;
}

// CLI usage: node send-email.js --from patricia@b2b-erklaervideo.de --to target@example.com --subject "Subject" --body "Email body text"
if (require.main === module) {
  const args = process.argv.slice(2);
  const getArg = (name) => {
    const idx = args.indexOf(`--${name}`);
    return idx !== -1 ? args[idx + 1] : null;
  };

  const from = getArg('from');
  const to = getArg('to');
  const subject = getArg('subject');
  const bodyFile = getArg('body-file');
  const body = bodyFile ? fs.readFileSync(bodyFile, 'utf8') : getArg('body');

  if (!from || !to || !subject || !body) {
    console.error('Usage: node send-email.js --from <email> --to <email> --subject <subject> --body <text>');
    console.error('  or:  node send-email.js --from <email> --to <email> --subject <subject> --body-file <path>');
    console.error('\nSet SMTP passwords as environment variables:');
    console.error('  SMTP_PASS_PATRICIA=... SMTP_PASS_VINAROSE=... etc.');
    process.exit(1);
  }

  sendEmail({ from, to, subject, text: body }).then(() => {
    console.log('Done.');
    process.exit(0);
  }).catch(err => {
    console.error('Failed:', err.message);
    process.exit(1);
  });
}

module.exports = { sendEmail, ACCOUNTS, SMTP_HOST, SMTP_PORT };
