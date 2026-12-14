import { PDFIT_LANGUAGES, type PdfitLanguage } from '@pdfit/pdfit/front/model/languagePreference';

export enum RSC {
  SETTINGS_MCP_TAB_TEXT = 'settings.mcp.tab.text',
  SETTINGS_MCP_GUIDE_MESSAGE = 'settings.mcp.guide.message',
  SETTINGS_MCP_EMPTY_MESSAGE = 'settings.mcp.empty.message',
  SETTINGS_MCP_TOOLS_TEXT = 'settings.mcp.tools.text',
  SETTINGS_MCP_REFRESH_BUTTON = 'settings.mcp.refresh.button',
  SETTINGS_MCP_TOKEN_LABEL = 'settings.mcp.token.label',
  SETTINGS_MCP_CLEAR_LABEL = 'settings.mcp.clear.label',
  SETTINGS_MCP_KEEP_MESSAGE = 'settings.mcp.keep.message',
  SETTINGS_MCP_CONNECT_BUTTON = 'settings.mcp.connect.button',
  SETTINGS_MCP_FAILED_ALERT = 'settings.mcp.failed.alert',
  SETTINGS_MCP_DENIED_ALERT = 'settings.mcp.denied.alert',
  SETTINGS_MCP_CHANGED_ALERT = 'settings.mcp.changed.alert',
  SETTINGS_MCP_URL_LABEL = 'settings.mcp.url.label',
}

const messages = {
  [RSC.SETTINGS_MCP_TAB_TEXT]: ["MCP","MCP","MCP","MCP","MCP","MCP","MCP","MCP","MCP","MCP","MCP","MCP"],
  [RSC.SETTINGS_MCP_GUIDE_MESSAGE]: ["选择阅读助手可以自动调用的工具。调用参数会发送到外部服务器。","Choose which tools the viewer bot can run automatically. Arguments go to the external server.","Elige qué herramientas puede ejecutar automáticamente el bot del lector. Los argumentos se envían al servidor externo.","اختر الأدوات التي يمكن لمساعد القارئ تشغيلها تلقائيًا. تُرسَل المدخلات إلى الخادم الخارجي.","वे टूल चुनें जिन्हें रीडर बॉट अपने आप चला सकता है। इनपुट बाहरी सर्वर पर जाते हैं।","Выберите инструменты для автоматического вызова ботом. Аргументы передаются внешнему серверу.","Choisissez les outils que le bot peut lancer automatiquement. Les paramètres sont envoyés au serveur externe.","Escolha as ferramentas que o bot pode usar automaticamente. Os argumentos vão para o servidor externo.","Pilih alat yang boleh dijalankan oleh bot pembaca secara automatik. Input dihantar ke pelayan luar.","রিডার বট নিজে থেকে যে টুল চালাতে পারবে সেগুলি বেছে নিন। ইনপুট বাইরের সার্ভারে পাঠানো হয়।","뷰어 봇이 자동으로 호출할 도구를 선택하세요. 도구에 입력한 값은 외부 서버로 전송됩니다.","ビューアのボットが自動で実行できるツールを選択します。引数は外部サーバーに送信されます。"],
  [RSC.SETTINGS_MCP_EMPTY_MESSAGE]: ["尚未添加 MCP 服务器。","No MCP servers yet.","Aún no hay servidores MCP.","لا توجد خوادم MCP بعد.","अभी कोई MCP सर्वर नहीं है।","Серверы MCP ещё не добавлены.","Aucun serveur MCP pour le moment.","Nenhum servidor MCP adicionado.","Belum ada pelayan MCP.","এখনও কোনো MCP সার্ভার নেই।","등록한 MCP 서버가 없습니다.","MCP サーバーは未登録です。"],
  [RSC.SETTINGS_MCP_TOOLS_TEXT]: ["工具","Tools","Herramientas","أدوات","टूल","Инструменты","Outils","Ferramentas","Alat","টুল","도구","ツール"],
  [RSC.SETTINGS_MCP_REFRESH_BUTTON]: ["刷新工具","Refresh tools","Actualizar herramientas","تحديث الأدوات","टूल रीफ़्रेश करें","Обновить инструменты","Actualiser les outils","Atualizar ferramentas","Muat semula alat","টুল রিফ্রেশ করুন","도구 새로고침","ツールを更新"],
  [RSC.SETTINGS_MCP_TOKEN_LABEL]: ["Bearer 令牌（可选）","Bearer token (optional)","Token Bearer (opcional)","رمز Bearer (اختياري)","Bearer टोकन (वैकल्पिक)","Токен Bearer (необязательно)","Jeton Bearer (facultatif)","Token Bearer (opcional)","Token Bearer (pilihan)","Bearer টোকেন (ঐচ্ছিক)","Bearer 토큰 (선택)","Bearer トークン（任意）"],
  [RSC.SETTINGS_MCP_CLEAR_LABEL]: ["删除已保存的令牌","Remove saved token","Borrar token guardado","حذف الرمز المحفوظ","सहेजा गया टोकन हटाएँ","Удалить сохранённый токен","Supprimer le jeton enregistré","Excluir token salvo","Padam token tersimpan","সংরক্ষিত টোকেন মুছুন","저장된 토큰 삭제","保存済みのトークンを削除"],
  [RSC.SETTINGS_MCP_KEEP_MESSAGE]: ["留空保留令牌。更改 URL 时请重新输入。","Leave blank to keep the token. Enter it again if the URL changes.","Deja en blanco para conservarlo. Si cambia la URL, vuelve a introducirlo.","اترك الحقل فارغًا للاحتفاظ بالرمز. أعد إدخاله إذا تغيّر العنوان.","टोकन रखने के लिए खाली छोड़ें। URL बदलने पर दोबारा डालें।","Оставьте пустым, чтобы сохранить токен. При смене URL введите его снова.","Laissez vide pour conserver le jeton. Saisissez-le à nouveau si l’URL change.","Deixe em branco para manter o token. Se a URL mudar, informe-o novamente.","Biarkan kosong untuk kekal. Masukkan semula jika URL berubah.","টোকেন রাখতে খালি রাখুন। URL বদলালে আবার লিখুন।","비워 두면 기존 토큰을 유지합니다. URL을 바꾸면 토큰을 다시 입력하세요.","空欄でトークンを保持します。URL を変更した場合は再入力してください。"],
  [RSC.SETTINGS_MCP_CONNECT_BUTTON]: ["连接并保存","Connect and save","Conectar y guardar","اتصال وحفظ","जोड़ें और सहेजें","Подключить и сохранить","Connecter et enregistrer","Conectar e salvar","Sambung dan simpan","সংযোগ করে সংরক্ষণ করুন","연결 후 저장","接続して保存"],
  [RSC.SETTINGS_MCP_FAILED_ALERT]: ["无法加载工具。请检查 URL 和令牌。","Could not load tools. Check the URL and token.","No se pudieron cargar las herramientas. Comprueba la URL y el token.","تعذّر تحميل الأدوات. تحقق من العنوان والرمز.","टूल लोड नहीं हुए। URL और टोकन जाँचें।","Проверьте URL и токен. Не удалось загрузить инструменты.","Chargement impossible. Vérifiez l’URL et le jeton.","Falha ao carregar ferramentas. Confira a URL e o token.","Gagal memuatkan alat. Semak URL dan token.","টুল লোড হয়নি। URL ও টোকেন যাচাই করুন।","도구를 불러오지 못했습니다. 서버 URL과 토큰을 확인하세요.","ツールを取得できません。URL とトークンを確認してください。"],
  [RSC.SETTINGS_MCP_DENIED_ALERT]: ["此账号无权访问该服务器。","This server is not allowed for your account.","Tu cuenta no tiene acceso a este servidor.","لا يملك حسابك إذنًا لهذا الخادم.","आपके खाते को इस सर्वर की अनुमति नहीं है।","Нет доступа к серверу.","Ce serveur est interdit pour votre compte.","Sua conta não tem acesso a este servidor.","Akaun anda tidak dibenarkan mengakses pelayan ini.","আপনার অ্যাকাউন্টে এই সার্ভারের অনুমতি নেই।","이 계정에서 허용한 서버 주소가 아닙니다.","このアカウントでは許可されていないサーバーです。"],
  [RSC.SETTINGS_MCP_CHANGED_ALERT]: ["设置已更改。请重试。","Settings changed. Try again.","Los ajustes cambiaron. Inténtalo de nuevo.","تغيّرت الإعدادات. أعد المحاولة.","सेटिंग बदली। फिर कोशिश करें।","Настройки изменены. Повторите попытку.","Réglages modifiés. Réessayez.","Configurações alteradas. Tente novamente.","Tetapan berubah. Cuba lagi.","সেটিংস বদলেছে। আবার চেষ্টা করুন।","설정이 변경됐습니다. 다시 시도하세요.","設定が変わりました。再試行してください。"],
  [RSC.SETTINGS_MCP_URL_LABEL]: ["Streamable HTTP URL","Streamable HTTP URL","Streamable HTTP URL","Streamable HTTP URL","Streamable HTTP URL","Streamable HTTP URL","Streamable HTTP URL","Streamable HTTP URL","Streamable HTTP URL","Streamable HTTP URL","Streamable HTTP URL","Streamable HTTP URL"],
} as const;

export function mcpText(language: PdfitLanguage, key: RSC) {
  return messages[key][PDFIT_LANGUAGES.indexOf(language)];
}
