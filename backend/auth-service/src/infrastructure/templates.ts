import type { EmailMessage } from '@mirona/shared';

const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!,
  );

function layout(appName: string, title: string, body: string): string {
  return `<div style="font-family:Arial,sans-serif;background:#f6f6f6;padding:30px">
  <div style="max-width:560px;margin:auto;background:#fff;border-radius:10px;padding:28px">
    <h2 style="color:#222;margin-top:0">${title}</h2>
    ${body}
    <p style="font-size:13px;color:#888;margin-top:28px">
      Si vous n'êtes pas à l'origine de cette demande, ignorez cet e-mail.<br>
      &copy; ${new Date().getFullYear()} ${escape(appName)}
    </p>
  </div>
</div>`;
}

const codeBox = (code: string) =>
  `<p style="text-align:center;margin:28px 0"><span style="display:inline-block;background:#111;color:#fff;font-size:24px;letter-spacing:6px;padding:12px 24px;border-radius:8px;font-weight:bold">${code}</span></p>`;

export function verificationEmail(
  appName: string,
  to: string,
  name: string,
  code: string,
  minutes: number,
): EmailMessage {
  return {
    to,
    subject: `${appName} : votre code de vérification`,
    text: `Bonjour ${name}, votre code de vérification ${appName} est ${code}. Il expire dans ${minutes} minutes.`,
    html: layout(
      appName,
      `Bienvenue ${escape(name)} !`,
      `<p>Voici votre code pour vérifier votre adresse e-mail :</p>${codeBox(code)}<p>Il expire dans ${minutes} minutes.</p>`,
    ),
  };
}

export function loginCodeEmail(appName: string, to: string, code: string, minutes: number): EmailMessage {
  return {
    to,
    subject: `${appName} : votre code de connexion`,
    text: `Votre code de connexion ${appName} est ${code}. Il expire dans ${minutes} minutes.`,
    html: layout(appName, 'Code de connexion', `${codeBox(code)}<p>Il expire dans ${minutes} minutes.</p>`),
  };
}

export function passwordResetEmail(
  appName: string,
  to: string,
  name: string,
  link: string,
  minutes: number,
): EmailMessage {
  return {
    to,
    subject: `${appName} : réinitialisation du mot de passe`,
    text: `Bonjour ${name}, pour choisir un nouveau mot de passe, ouvrez ce lien (valable ${minutes} minutes) : ${link}`,
    html: layout(
      appName,
      'Réinitialiser votre mot de passe',
      `<p>Bonjour ${escape(name)},</p><p>Cliquez sur le bouton pour choisir un nouveau mot de passe. Le lien est valable ${minutes} minutes.</p>
       <p style="text-align:center;margin:28px 0"><a href="${escape(link)}" style="background:#111;color:#fff;padding:12px 22px;border-radius:8px;text-decoration:none">Choisir un mot de passe</a></p>`,
    ),
  };
}

export const smsCode = (appName: string, code: string, minutes: number) =>
  `${appName} : votre code est ${code}. Il expire dans ${minutes} min. Ne le partagez avec personne.`;
