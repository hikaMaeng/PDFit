import { PdfitSettingsPage, StudyEducationSettings } from '@pdfit/pdfit/client/service';
import AIServersTab from './settings/AIServersTab';

export default function SettingsPage() {
  return <PdfitSettingsPage aiSettings={<AIServersTab />} educationSettings={<StudyEducationSettings />} />;
}
