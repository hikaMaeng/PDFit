import { PDFIT_LANGUAGES, type PdfitLanguage } from '@pdfit/pdfit/front/model/languagePreference';

export const RSC = {
  ACCOUNT_ENTRY_SIGN_IN: 'account.entry.signIn.button',
  ACCOUNT_ENTRY_SIGN_UP: 'account.entry.signUp.button',
  ACCOUNT_ENTRY_EMAIL: 'account.entry.email.label',
  ACCOUNT_ENTRY_PASSWORD: 'account.entry.password.label',
  ACCOUNT_ENTRY_NEW_PASSWORD: 'account.entry.newPassword.label',
  ACCOUNT_ENTRY_CURRENT_PASSWORD: 'account.entry.currentPassword.label',
  ACCOUNT_ENTRY_LOADING: 'account.entry.loading.status',
  ACCOUNT_ENTRY_INVALID_CREDENTIALS: 'account.entry.invalidCredentials.alert',
  ACCOUNT_ENTRY_EMAIL_IN_USE: 'account.entry.emailInUse.alert',
  ACCOUNT_ENTRY_INVALID_PASSWORD: 'account.entry.invalidPassword.alert',
  ACCOUNT_ENTRY_PASSWORD_REQUIREMENT: 'account.entry.passwordRequirement.message',
  ACCOUNT_ENTRY_UNAVAILABLE: 'account.entry.unavailable.alert',
  ACCOUNT_ENTRY_RATE_LIMIT: 'account.entry.rateLimit.alert',
  ACCOUNT_ENTRY_RETRY: 'account.entry.retry.button',
  ACCOUNT_ENTRY_LANGUAGE: 'account.entry.language.label',
  ACCOUNT_SETTINGS_TAB: 'account.settings.tab.text',
  ACCOUNT_SETTINGS_CHANGE_PASSWORD: 'account.settings.changePassword.button',
  ACCOUNT_SETTINGS_UPDATED: 'account.settings.updated.status',
  ACCOUNT_SETTINGS_SIGN_OUT: 'account.settings.signOut.button',
  ACCOUNT_SETTINGS_DELETE: 'account.settings.delete.button',
  ACCOUNT_SETTINGS_DELETE_NOTICE: 'account.settings.deleteNotice.message',
  ACCOUNT_SETTINGS_CANCEL: 'account.settings.cancel.button',
} as const;

type AccountText = (typeof RSC)[keyof typeof RSC];
type LocalizedRow = readonly [string, string, string, string, string, string, string, string, string, string, string, string];

// Language order follows PDFIT_LANGUAGES.
const messages = {
  [RSC.ACCOUNT_ENTRY_SIGN_IN]: ['登录', 'Sign in', 'Iniciar sesión', 'تسجيل الدخول', 'साइन इन करें', 'Войти', 'Se connecter', 'Entrar', 'Log masuk', 'সাইন ইন', '로그인', 'ログイン'],
  [RSC.ACCOUNT_ENTRY_SIGN_UP]: ['创建账号', 'Create account', 'Crear cuenta', 'إنشاء حساب', 'खाता बनाएँ', 'Создать аккаунт', 'Créer un compte', 'Criar conta', 'Cipta akaun', 'অ্যাকাউন্ট তৈরি করুন', '회원가입', 'アカウントを作成'],
  [RSC.ACCOUNT_ENTRY_EMAIL]: ['电子邮箱', 'Email', 'Correo electrónico', 'البريد الإلكتروني', 'ईमेल', 'Электронная почта', 'Adresse e-mail', 'E-mail', 'E-mel', 'ইমেইল', '이메일', 'メールアドレス'],
  [RSC.ACCOUNT_ENTRY_PASSWORD]: ['密码', 'Password', 'Contraseña', 'كلمة المرور', 'पासवर्ड', 'Пароль', 'Mot de passe', 'Senha', 'Kata laluan', 'পাসওয়ার্ড', '비밀번호', 'パスワード'],
  [RSC.ACCOUNT_ENTRY_NEW_PASSWORD]: ['新密码', 'New password', 'Nueva contraseña', 'كلمة المرور الجديدة', 'नया पासवर्ड', 'Новый пароль', 'Nouveau mot de passe', 'Nova senha', 'Kata laluan baharu', 'নতুন পাসওয়ার্ড', '새 비밀번호', '新しいパスワード'],
  [RSC.ACCOUNT_ENTRY_CURRENT_PASSWORD]: ['当前密码', 'Current password', 'Contraseña actual', 'كلمة المرور الحالية', 'वर्तमान पासवर्ड', 'Текущий пароль', 'Mot de passe actuel', 'Senha atual', 'Kata laluan semasa', 'বর্তমান পাসওয়ার্ড', '현재 비밀번호', '現在のパスワード'],
  [RSC.ACCOUNT_ENTRY_LOADING]: ['正在确认登录状态', 'Checking session', 'Comprobando la sesión', 'جارٍ التحقق من الجلسة', 'सत्र जाँचा जा रहा है', 'Проверяем сеанс', 'Vérification de la session', 'Verificando a sessão', 'Menyemak sesi', 'সেশন পরীক্ষা হচ্ছে', '로그인 상태 확인 중', 'ログイン状態を確認中'],
  [RSC.ACCOUNT_ENTRY_INVALID_CREDENTIALS]: ['请检查邮箱和密码。', 'Check your email and password.', 'Comprueba el correo y la contraseña.', 'تحقق من بريدك الإلكتروني وكلمة المرور.', 'ईमेल और पासवर्ड जाँचें।', 'Проверьте почту и пароль.', 'Vérifiez votre adresse e-mail et votre mot de passe.', 'Confira o e-mail e a senha.', 'Semak e-mel dan kata laluan.', 'ইমেইল ও পাসওয়ার্ড পরীক্ষা করুন।', '이메일과 비밀번호를 확인해 주세요.', 'メールアドレスとパスワードを確認してください。'],
  [RSC.ACCOUNT_ENTRY_EMAIL_IN_USE]: ['此邮箱已注册。', 'An account already uses this email.', 'Ya hay una cuenta con este correo.', 'يوجد حساب يستخدم هذا البريد الإلكتروني.', 'इस ईमेल से पहले ही एक खाता बना है।', 'Этот адрес почты уже используется.', 'Un compte utilise déjà cette adresse e-mail.', 'Já existe uma conta com este e-mail.', 'E-mel ini sudah digunakan oleh akaun lain.', 'এই ইমেইলে ইতিমধ্যে একটি অ্যাকাউন্ট আছে।', '이미 가입한 이메일입니다.', 'このメールアドレスは登録済みです。'],
  [RSC.ACCOUNT_ENTRY_INVALID_PASSWORD]: ['新密码不符合要求。', 'The new password does not meet the requirements.', 'La nueva contraseña no cumple los requisitos.', 'كلمة المرور الجديدة لا تستوفي الشروط.', 'नया पासवर्ड आवश्यक शर्तें पूरी नहीं करता।', 'Новый пароль не соответствует требованиям.', 'Le nouveau mot de passe ne respecte pas les exigences.', 'A nova senha não atende aos requisitos.', 'Kata laluan baharu tidak memenuhi syarat.', 'নতুন পাসওয়ার্ডটি শর্ত পূরণ করে না।', '새 비밀번호가 요구사항을 충족하지 않습니다.', '新しいパスワードが要件を満たしていません。'],
  [RSC.ACCOUNT_ENTRY_PASSWORD_REQUIREMENT]: ['至少 12 个字符。', 'Use at least 12 characters.', 'Usa al menos 12 caracteres.', 'استخدم 12 حرفًا على الأقل.', 'कम से कम 12 वर्ण इस्तेमाल करें।', 'Используйте не менее 12 символов.', 'Utilisez au moins 12 caractères.', 'Use pelo menos 12 caracteres.', 'Gunakan sekurang-kurangnya 12 aksara.', 'অন্তত ১২টি অক্ষর ব্যবহার করুন।', '12자 이상 입력해 주세요.', '12文字以上で入力してください。'],
  [RSC.ACCOUNT_ENTRY_UNAVAILABLE]: ['暂时无法访问账号。请重试。', 'Account access is temporarily unavailable. Try again.', 'El acceso a la cuenta no está disponible. Inténtalo de nuevo.', 'الوصول إلى الحساب غير متاح مؤقتًا. حاول مجددًا.', 'खाते तक पहुँच अस्थायी रूप से उपलब्ध नहीं है। फिर कोशिश करें।', 'Доступ к аккаунту временно недоступен. Повторите попытку.', 'L’accès au compte est temporairement indisponible. Réessayez.', 'O acesso à conta está indisponível no momento. Tente novamente.', 'Akses akaun tidak tersedia buat masa ini. Cuba lagi.', 'অ্যাকাউন্টে প্রবেশ সাময়িকভাবে বন্ধ। আবার চেষ্টা করুন।', '지금은 계정에 접속할 수 없습니다. 다시 시도해 주세요.', '現在アカウントにアクセスできません。もう一度お試しください。'],
  [RSC.ACCOUNT_ENTRY_RATE_LIMIT]: ['请稍等再试。', 'Wait a moment and try again.', 'Espera un momento y vuelve a intentarlo.', 'انتظر قليلًا ثم حاول مجددًا.', 'कुछ देर रुककर फिर कोशिश करें।', 'Подождите немного и повторите попытку.', 'Patientez un instant, puis réessayez.', 'Aguarde um pouco e tente novamente.', 'Tunggu sebentar dan cuba lagi.', 'কিছুক্ষণ অপেক্ষা করে আবার চেষ্টা করুন।', '잠시 기다린 후 다시 시도해 주세요.', '少し待ってから再度お試しください。'],
  [RSC.ACCOUNT_ENTRY_RETRY]: ['重试', 'Try again', 'Volver a intentar', 'حاول مجددًا', 'फिर कोशिश करें', 'Повторить попытку', 'Réessayer', 'Tentar novamente', 'Cuba lagi', 'আবার চেষ্টা করুন', '다시 시도', '再試行'],
  [RSC.ACCOUNT_ENTRY_LANGUAGE]: ['语言', 'Language', 'Idioma', 'اللغة', 'भाषा', 'Язык', 'Langue', 'Idioma', 'Bahasa', 'ভাষা', '언어', '言語'],
  [RSC.ACCOUNT_SETTINGS_TAB]: ['账号', 'Account', 'Cuenta', 'الحساب', 'खाता', 'Аккаунт', 'Compte', 'Conta', 'Akaun', 'অ্যাকাউন্ট', '계정', 'アカウント'],
  [RSC.ACCOUNT_SETTINGS_CHANGE_PASSWORD]: ['更改密码', 'Change password', 'Cambiar contraseña', 'تغيير كلمة المرور', 'पासवर्ड बदलें', 'Изменить пароль', 'Modifier le mot de passe', 'Alterar senha', 'Tukar kata laluan', 'পাসওয়ার্ড পরিবর্তন করুন', '비밀번호 변경', 'パスワードを変更'],
  [RSC.ACCOUNT_SETTINGS_UPDATED]: ['密码已更改。', 'Password changed.', 'Contraseña cambiada.', 'تم تغيير كلمة المرور.', 'पासवर्ड बदल गया।', 'Пароль изменён.', 'Mot de passe modifié.', 'Senha alterada.', 'Kata laluan telah ditukar.', 'পাসওয়ার্ড পরিবর্তন হয়েছে।', '비밀번호를 변경했습니다.', 'パスワードを変更しました。'],
  [RSC.ACCOUNT_SETTINGS_SIGN_OUT]: ['退出登录', 'Sign out', 'Cerrar sesión', 'تسجيل الخروج', 'साइन आउट करें', 'Выйти', 'Se déconnecter', 'Sair', 'Log keluar', 'সাইন আউট', '로그아웃', 'ログアウト'],
  [RSC.ACCOUNT_SETTINGS_DELETE]: ['删除账号', 'Delete account', 'Eliminar cuenta', 'حذف الحساب', 'खाता हटाएँ', 'Удалить аккаунт', 'Supprimer le compte', 'Excluir conta', 'Padam akaun', 'অ্যাকাউন্ট মুছুন', '계정 삭제', 'アカウントを削除'],
  [RSC.ACCOUNT_SETTINGS_DELETE_NOTICE]: ['删除账号会清除你的书库资料。原始 PDF 文件会保留。', 'Deleting your account removes your personal library data. Original PDF files stay in place.', 'Se eliminarán los datos personales de tu biblioteca. Los archivos PDF originales se conservarán.', 'سيُحذف حسابك وبيانات مكتبتك الشخصية. ستبقى ملفات PDF الأصلية في مكانها.', 'खाता हटाने पर निजी पुस्तकालय डेटा मिट जाएगा। मूल PDF फ़ाइलें बनी रहेंगी।', 'Будут удалены ваши данные библиотеки. Исходные PDF-файлы останутся.', 'Les données personnelles de votre bibliothèque seront supprimées. Les PDF d’origine seront conservés.', 'Os dados da sua biblioteca pessoal serão apagados. Os PDFs originais serão preservados.', 'Data pustaka peribadi anda akan dipadam. Fail PDF asal akan kekal.', 'আপনার ব্যক্তিগত লাইব্রেরির তথ্য মুছে যাবে। মূল PDF ফাইলগুলো থাকবে।', '내 서재 데이터가 삭제됩니다. 원본 PDF 파일은 그대로 남습니다.', '個人ライブラリのデータが削除されます。元のPDFファイルは残ります。'],
  [RSC.ACCOUNT_SETTINGS_CANCEL]: ['取消', 'Cancel', 'Cancelar', 'إلغاء', 'रद्द करें', 'Отмена', 'Annuler', 'Cancelar', 'Batal', 'বাতিল', '취소', 'キャンセル'],
} satisfies Record<AccountText, LocalizedRow>;

export function accountText(language: PdfitLanguage, key: AccountText): string {
  const values = messages[key];
  return values[PDFIT_LANGUAGES.indexOf(language)] ?? values[PDFIT_LANGUAGES.indexOf('en')];
}

export function accountErrorKey(code: string): AccountText {
  switch (code) {
    case 'INVALID_CREDENTIALS':
    case 'INVALID_SIGNUP': return RSC.ACCOUNT_ENTRY_INVALID_CREDENTIALS;
    case 'EMAIL_IN_USE': return RSC.ACCOUNT_ENTRY_EMAIL_IN_USE;
    case 'INVALID_NEW_PASSWORD': return RSC.ACCOUNT_ENTRY_INVALID_PASSWORD;
    case 'TRY_LATER': return RSC.ACCOUNT_ENTRY_RATE_LIMIT;
    default: return RSC.ACCOUNT_ENTRY_UNAVAILABLE;
  }
}
