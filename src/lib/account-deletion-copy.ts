import { currentLanguage } from '@/lib/languages';

const copy = {
  en: {
    title: 'Delete your Xpeed account',
    scope: 'You can ask Xpeed to permanently delete your account and the personal data tied to it, including your profile, vehicles, trips, laps, telemetry, uploaded files and share links.',
    timing: 'Xpeed verifies the request before processing it. Security, legal and deletion records may be kept where needed. Copies in backups expire on their backup schedule. Your Google account stays active.',
    signIn: 'Sign in to request deletion',
    fallback: 'If you cannot sign in, email Xpeed support. Tell us you want to delete your Xpeed account and include the email address or phone number you used to sign in. We will verify that the account is yours before deleting it. Keep passwords and verification codes private.',
    confirm: 'I want Xpeed to permanently delete this account and its data.',
    submit: 'Request account deletion',
    sending: 'Sending request…',
    received: 'Xpeed received your deletion request. Save this reference if you contact support.',
    failed: 'Xpeed could not send your request. Try again in a moment or contact support below.',
    loading: 'Checking your session…',
    account: 'Signed in as',
    settings: 'Delete Xpeed account',
    back: 'Back to Settings',
  },
  'pt-BR': {
    title: 'Excluir sua conta Xpeed',
    scope: 'Você pode pedir ao Xpeed que exclua permanentemente sua conta e os dados pessoais associados a ela, incluindo perfil, veículos, viagens, voltas, telemetria, arquivos enviados e links compartilhados.',
    timing: 'O Xpeed verifica o pedido antes de processá-lo. Registros de segurança, legais e de exclusão podem ser mantidos quando necessário. As cópias de segurança expiram conforme seu próprio prazo. Sua conta Google continua ativa.',
    signIn: 'Entrar para pedir a exclusão',
    fallback: 'Se você não conseguir entrar, envie um e-mail ao suporte do Xpeed. Informe que quer excluir sua conta Xpeed e inclua o e-mail ou telefone que você usou para entrar. Confirmaremos que a conta é sua antes de excluí-la. Mantenha senhas e códigos de verificação em sigilo.',
    confirm: 'Quero que o Xpeed exclua permanentemente esta conta e seus dados.',
    submit: 'Pedir exclusão da conta',
    sending: 'Enviando pedido…',
    received: 'O Xpeed recebeu seu pedido de exclusão. Guarde este protocolo para falar com o suporte.',
    failed: 'O Xpeed não conseguiu enviar seu pedido. Tente de novo em instantes ou fale com o suporte abaixo.',
    loading: 'Verificando sua sessão…',
    account: 'Você entrou como',
    settings: 'Excluir conta Xpeed',
    back: 'Voltar às configurações',
  },
  'es-ES': {
    title: 'Eliminar tu cuenta de Xpeed',
    scope: 'Puedes pedir a Xpeed que elimine permanentemente tu cuenta y los datos personales asociados, incluidos tu perfil, vehículos, viajes, vueltas, telemetría, archivos y enlaces compartidos.',
    timing: 'Xpeed verifica la solicitud antes de tramitarla. Los registros de seguridad, legales y de eliminación pueden conservarse cuando sea necesario. Las copias de seguridad caducan según su calendario. Tu cuenta de Google sigue activa.',
    signIn: 'Inicia sesión para solicitar la eliminación',
    fallback: 'Si no puedes iniciar sesión, escribe al soporte de Xpeed. Indica que quieres eliminar tu cuenta de Xpeed e incluye el correo electrónico o número de teléfono que usaste para iniciar sesión. Verificaremos que la cuenta es tuya antes de eliminarla. Mantén tus contraseñas y códigos de verificación en privado.',
    confirm: 'Quiero que Xpeed elimine permanentemente esta cuenta y sus datos.',
    submit: 'Solicitar la eliminación de la cuenta',
    sending: 'Enviando solicitud…',
    received: 'Xpeed ha recibido tu solicitud de eliminación. Guarda esta referencia para contactar con soporte.',
    failed: 'Xpeed no ha podido enviar tu solicitud. Vuelve a intentarlo en unos instantes o contacta con soporte.',
    loading: 'Comprobando tu sesión…',
    account: 'Sesión iniciada como',
    settings: 'Eliminar cuenta de Xpeed',
    back: 'Volver a Configuración',
  },
};

export function accountDeletionCopy(language: string | undefined) {
  return copy[currentLanguage(language).code];
}
