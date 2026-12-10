import { PdfitSettingsPage, StudyEducationSettings, usePdfitI18n } from '@pdfit/pdfit/client/service';
import { accountText, RSC } from '../auth/resource';
import AccountTab from './settings/AccountTab';
import AIServersTab from './settings/AIServersTab';

export default function SettingsPage() {
  const { language } = usePdfitI18n();
  return <PdfitSettingsPage
    accountSettings={{ label: accountText(language, RSC.ACCOUNT_SETTINGS_TAB), content: <AccountTab /> }}
    aiSettings={<AIServersTab />} educationSettings={<StudyEducationSettings />} />;
}
