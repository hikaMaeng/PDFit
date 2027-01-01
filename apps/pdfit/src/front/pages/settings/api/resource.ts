import { PDFIT_LANGUAGES, type PdfitLanguage } from '@pdfit/pdfit/front/model/languagePreference';

export enum RSC {
  SETTINGS_API_WRITES_MESSAGE = 'settings.api.writes.message',
  SETTINGS_API_DELETE_TEXT = 'settings.api.delete.text',
  SETTINGS_API_TAB_TEXT = 'settings.api.tab.text',
  SETTINGS_API_TITLE_TEXT = 'settings.api.title.text',
  SETTINGS_API_SCOPE_MESSAGE = 'settings.api.scope.message',
  SETTINGS_API_NAME_LABEL = 'settings.api.name.label',
  SETTINGS_API_ISSUE_BUTTON = 'settings.api.issue.button',
  SETTINGS_API_ONCE_MESSAGE = 'settings.api.once.message',
  SETTINGS_API_COPY_BUTTON = 'settings.api.copy.button',
  SETTINGS_API_COPIED_STATUS = 'settings.api.copied.status',
  SETTINGS_API_VERIFY_BUTTON = 'settings.api.verify.button',
  SETTINGS_API_SUCCESS_STATUS = 'settings.api.success.status',
  SETTINGS_API_REVOKE_BUTTON = 'settings.api.revoke.button',
  SETTINGS_API_CONFIRM_MESSAGE = 'settings.api.confirm.message',
  SETTINGS_API_EMPTY_MESSAGE = 'settings.api.empty.message',
  SETTINGS_API_EXPIRES_TEXT = 'settings.api.expires.text',
  SETTINGS_API_FAILED_ALERT = 'settings.api.failed.alert',
  SETTINGS_API_REFERENCE_TEXT = 'settings.api.reference.text',
  SETTINGS_API_USAGE_MESSAGE = 'settings.api.usage.message',
  SETTINGS_API_FILES_TEXT = 'settings.api.files.text',
  SETTINGS_API_REMOVE_TEXT = 'settings.api.remove.text',
  SETTINGS_API_RENAME_TEXT = 'settings.api.rename.text',
  SETTINGS_API_COVER_TEXT = 'settings.api.cover.text',
}

const messages = {
  [RSC.SETTINGS_API_DELETE_TEXT]: ["删除 PDF","Delete PDF","Eliminar PDF","حذف PDF","PDF हटाएँ","Удалить PDF","Supprimer le PDF","Excluir PDF","Padam PDF","PDF মুছুন","PDF 삭제","PDF を削除"],
  [RSC.SETTINGS_API_WRITES_MESSAGE]: ["同名上传会覆盖文件。重命名、移动和删除在后台完成。","Uploads can replace files with the same name. Renames, moves and deletions finish in the background.","Una carga puede sustituir un archivo del mismo nombre. El cambio de nombre, traslado y borrado terminan en segundo plano.","قد يستبدل الرفع ملفًا بالاسم نفسه. يكتمل تغيير الاسم والنقل والحذف في الخلفية.","समान नाम वाली फ़ाइल बदल सकती है। नाम बदलना, स्थानांतरण और हटाना पृष्ठभूमि में पूरा होता है।","Загрузка может заменить одноимённый файл. Переименование, перенос и удаление завершаются в фоне.","Un envoi peut remplacer un fichier du même nom. Le renommage, le déplacement et la suppression se terminent en arrière-plan.","O envio pode substituir um arquivo de mesmo nome. Renomear, mover e excluir são operações concluídas em segundo plano.","Muat naik boleh menggantikan fail dengan nama yang sama. Penamaan semula, pemindahan dan pemadaman selesai di latar belakang.","আপলোড একই নামের ফাইল বদলে দিতে পারে। নাম বদল, স্থানান্তর এবং মোছার কাজ পটভূমিতে শেষ হয়।","같은 폴더에 같은 이름으로 업로드하면 기존 파일을 덮어쓸 수 있습니다. 이름 변경·이동·삭제는 서재에 먼저 반영되고 디스크 작업은 뒤이어 끝납니다.","同名のファイルは上書きされる場合があります。名前変更、移動、削除はバックグラウンドで完了します。"],
  [RSC.SETTINGS_API_TAB_TEXT]: ["API","API","API","API","API","API","API","API","API","API","API","API"],
  [RSC.SETTINGS_API_TITLE_TEXT]: ["API 令牌","API tokens","Tokens de API","رموز API","API टोकन","Токены API","Jetons API","Tokens de API","Token API","API টোকেন","API 토큰","API トークン"],
  [RSC.SETTINGS_API_SCOPE_MESSAGE]: ["持有者可在 {days} 天内读取书库列表、编辑和删除 PDF。","Anyone with a token can list this library, edit and delete PDFs for {days} days.","Quien tenga el token podrá listar la biblioteca, editar y borrar PDF durante {days} días.","يمكن لحامل الرمز عرض فهرس المكتبة وتعديل ملفات PDF وحذفها لمدة {days} يومًا.","टोकन धारक {days} दिन तक सूची देख सकता है और PDF बदल या हटा सकता है।","Токен даёт доступ к списку книг, изменению и удалению PDF на {days} дней.","Pendant {days} jours, le titulaire peut consulter le catalogue, modifier et supprimer des PDF.","O token permite listar a biblioteca, editar e excluir PDFs por {days} dias.","Pemegang token boleh menyenaraikan buku, mengedit dan memadam PDF selama {days} hari.","টোকেনধারী {days} দিন বইয়ের তালিকা দেখতে এবং PDF বদলাতে বা মুছতে পারবেন।","토큰이 있으면 {days}일 동안 이 계정의 서재 목록을 읽고 PDF를 수정하거나 삭제할 수 있습니다.","トークンの所持者は {days} 日間、書庫の一覧取得、PDF の編集と削除ができます。"],
  [RSC.SETTINGS_API_NAME_LABEL]: ["令牌名称","Token name","Nombre del token","اسم الرمز","टोकन का नाम","Имя токена","Nom du jeton","Nome do token","Nama token","টোকেনের নাম","토큰 이름","トークン名"],
  [RSC.SETTINGS_API_ISSUE_BUTTON]: ["生成令牌","Create token","Crear token","إنشاء رمز","टोकन बनाएँ","Создать токен","Créer un jeton","Criar token","Cipta token","টোকেন তৈরি করুন","토큰 발급","トークンを発行"],
  [RSC.SETTINGS_API_ONCE_MESSAGE]: ["请立即复制。关闭后无法再次查看。","Copy now. You cannot view this token again.","Cópialo ahora. No podrás volver a verlo.","انسخه الآن. لن يظهر مرة أخرى.","अभी कॉपी करें। यह फिर नहीं दिखेगा।","Скопируйте сейчас. Токен больше не появится.","Copiez-le maintenant. Il ne sera plus visible.","Copie agora. Não será possível vê-lo novamente.","Salin sekarang. Token tidak akan dipaparkan lagi.","এখনই কপি করুন। পরে আর দেখা যাবে না।","지금 토큰을 복사해 보관하세요. 이 화면을 닫으면 다시 볼 수 없습니다.","今すぐコピーしてください。閉じると再表示できません。"],
  [RSC.SETTINGS_API_COPY_BUTTON]: ["复制","Copy","Copiar","نسخ","कॉपी करें","Копировать","Copier","Copiar","Salin","কপি","복사","コピー"],
  [RSC.SETTINGS_API_COPIED_STATUS]: ["已复制","Copied","Copiado","تم النسخ","कॉपी हो गया","Скопировано","Copié","Copiado","Disalin","কপি হয়েছে","복사됨","コピー済み"],
  [RSC.SETTINGS_API_VERIFY_BUTTON]: ["测试连接","Test connection","Probar conexión","اختبار الاتصال","कनेक्शन जाँचें","Проверить подключение","Tester la connexion","Testar conexão","Uji sambungan","সংযোগ পরীক্ষা","연결 확인","接続確認"],
  [RSC.SETTINGS_API_SUCCESS_STATUS]: ["已读取文件夹列表","Folder list retrieved","Lista de carpetas recibida","تم جلب المجلدات","फ़ोल्डर सूची मिली","Список папок получен","Liste des dossiers reçue","Lista de pastas recebida","Senarai folder diterima","ফোল্ডারের তালিকা পাওয়া গেছে","폴더 목록 조회 성공","フォルダー一覧を取得しました"],
  [RSC.SETTINGS_API_REVOKE_BUTTON]: ["撤销","Revoke","Revocar","إلغاء الرمز","रद्द करें","Отозвать","Révoquer","Revogar","Batalkan","বাতিল করুন","폐기","失効させる"],
  [RSC.SETTINGS_API_CONFIRM_MESSAGE]: ["撤销后使用此令牌的请求将失败。","Requests using this token will stop working.","Las solicitudes con este token dejarán de funcionar.","ستفشل الطلبات بهذا الرمز.","इस टोकन के अनुरोध बंद हो जाएँगे।","Запросы с этим токеном перестанут работать.","Les requêtes avec ce jeton échoueront.","As solicitações com este token vão falhar.","Permintaan dengan token ini akan gagal.","এই টোকেনে আর অনুরোধ চলবে না।","폐기하면 이 토큰을 쓰는 프로그램에서 더 이상 API를 호출할 수 없습니다.","このトークンからのリクエストは無効になります。"],
  [RSC.SETTINGS_API_EMPTY_MESSAGE]: ["没有有效令牌","No active tokens","Sin tokens activos","لا رموز نشطة","कोई सक्रिय टोकन नहीं","Нет активных токенов","Aucun jeton actif","Nenhum token ativo","Tiada token aktif","কোনও সক্রিয় টোকেন নেই","사용 중인 토큰이 없습니다.","有効なトークンはありません"],
  [RSC.SETTINGS_API_EXPIRES_TEXT]: ["到期","Expires","Caduca","ينتهي","समाप्ति","Истекает","Expire le","Expira em","Tamat","মেয়াদ শেষ","만료","有効期限"],
  [RSC.SETTINGS_API_FAILED_ALERT]: ["操作失败，请重试。","Request failed. Try again.","Error. Inténtalo de nuevo.","تعذّر الطلب. حاول مجددًا.","अनुरोध विफल। पुनः प्रयास करें।","Ошибка. Повторите запрос.","Échec de la demande. Réessayez.","Falha na solicitação. Tente novamente.","Gagal. Cuba lagi.","ব্যর্থ হয়েছে। আবার চেষ্টা করুন।","요청을 처리하지 못했습니다. 다시 시도하세요.","処理できませんでした。再試行してください。"],
  [RSC.SETTINGS_API_REFERENCE_TEXT]: ["API 参考","API reference","Referencia de API","مرجع API","API संदर्भ","Справочник API","Référence API","Referência da API","Rujukan API","API নির্দেশিকা","API 목록과 호출 예시","API 一覧と使用例"],
  [RSC.SETTINGS_API_USAGE_MESSAGE]: ["将令牌保存到环境变量 PDFIT_TOKEN。对路径和查询值进行 URL 编码。","Set the PDFIT_TOKEN environment variable. URL-encode path and query values.","Define la variable PDFIT_TOKEN. Codifica los valores de ruta y consulta para URL.","اضبط متغير البيئة PDFIT_TOKEN ورمّز قيم المسار والاستعلام بصيغة URL.","PDFIT_TOKEN सेट करें। पथ और क्वेरी मान URL-एन्कोड करें।","Задайте переменную PDFIT_TOKEN. Кодируйте значения пути и запроса для URL.","Définissez la variable PDFIT_TOKEN. Encodez les valeurs du chemin et de la requête pour les URL.","Defina a variável PDFIT_TOKEN. Codifique os valores de caminho e consulta para URL.","Tetapkan pemboleh ubah PDFIT_TOKEN. Gunakan pengekodan URL pada nilai laluan dan pertanyaan.","PDFIT_TOKEN সেট করুন। পাথ ও কোয়েরির মান URL-এনকোড করুন।","토큰을 환경 변수 PDFIT_TOKEN에 저장한 뒤 아래 예시를 실행하세요. 경로와 쿼리의 이름은 URL 인코딩합니다. 하위 폴더의 /는 %2F로 씁니다.","環境変数 PDFIT_TOKEN を設定し、パスとクエリの値を URL エンコードしてください。"],
  [RSC.SETTINGS_API_FILES_TEXT]: ["PDF 列表","List PDFs","Listar PDF","قائمة PDF","PDF सूची","Список PDF","Liste des PDF","Listar PDFs","Senarai PDF","PDF তালিকা","PDF 목록","PDF 一覧"],
  [RSC.SETTINGS_API_REMOVE_TEXT]: ["移除标签","Detach tag","Quitar etiqueta","إزالة الوسم","टैग हटाएँ","Снять метку","Retirer une étiquette","Remover etiqueta","Alih keluar tag","ট্যাগ সরান","이 PDF에서 태그 제거","タグを外す"],
  [RSC.SETTINGS_API_RENAME_TEXT]: ["重命名 PDF","Rename PDF","Renombrar PDF","إعادة تسمية PDF","PDF का नाम बदलें","Переименовать PDF","Renommer le PDF","Renomear PDF","Namakan semula PDF","PDF নাম বদলান","PDF 이름 변경","PDF 名を変更"],
  [RSC.SETTINGS_API_COVER_TEXT]: ["设置封面","Set cover","Cambiar portada","تعيين الغلاف","कवर लगाएँ","Задать обложку","Choisir la couverture","Definir capa","Tetapkan kulit","প্রচ্ছদ দিন","표지 이미지 설정","表紙を設定"],
} as const;

export function apiText(language: PdfitLanguage, key: RSC) {
  return messages[key][PDFIT_LANGUAGES.indexOf(language)];
}
