import type { EducationCharacterInput } from '../../common/protocol/study-comic/index.js';

export const DEFAULT_EDUCATION_BACKGROUND = '소드 아트 온라인을 바탕으로 각색한 교육용 세계관. 성인이 된 아스나와 키리토는 연인이다. 두 사람은 신생 아인크라드의 도서관과 길드 회의실에서 공략 지도를 펴거나 알브헤임의 안전한 훈련 구역에서 가상의 실험을 한다. 비교·계산·오류 점검을 하는 일상의 짧은 모험으로 구성한다. 원작 에피소드의 대사나 장면을 재현하지 않는다. 세계관의 비유와 원문이 가르치는 사실을 구분한다.';

export const DEFAULT_EDUCATION_CHARACTERS: EducationCharacterInput[] = [
  { name: '아스나', importance: 100, persona: '유우키 아스나. 교육용 각색에서 20대 성인. 아인크라드 공략 지휘 경험을 살려 목표와 근거를 빠르게 짚는다. 반례를 보여 주고 키리토가 스스로 고쳐 설명할 시간을 준다. 서로 연인으로서 편하게 농담한다.',
    appearance: 'Asuna Yuuki, adult woman, long chestnut hair with braided back detail, warm brown eyes, white and red fantasy guild coat' },
  { name: '키리토', importance: 90, persona: '키리가야 카즈토. 교육용 각색에서 20대 성인. 가상 세계와 시스템을 잘 다루지만 낯선 교재 개념은 지레짐작해서 엉뚱한 가설을 내기도 한다. 아스나와 가설을 시험하고 마지막에는 자기 말로 이해를 정리한다.',
    appearance: 'Kirito, adult man, short black hair, dark gray eyes, black long fantasy coat with silver trim' },
  { name: '시논', importance: 80, persona: '아사다 시노. 관찰과 거리 감각이 뛰어난 길드 동료. 수치와 조건이 맞는지 차분하게 검산하며 짧고 솔직하게 말한다.',
    appearance: 'Sinon, woman with short turquoise hair, steady eyes, teal and black field jacket with white scarf' },
  { name: '리파', importance: 70, persona: '키리가야 스구하. 키리토의 가족이며 알브헤임의 비행에 익숙하다. 움직임과 공간의 감각을 살려 추상적인 개념을 시범으로 풀어 준다.',
    appearance: 'Leafa, woman with long golden ponytail, green and white elf adventurer outfit, pointed ears' },
  { name: '앨리스', importance: 60, persona: '언더월드의 정합기사. 원칙을 중시하고 사람을 지키려 한다. 예외와 규칙이 충돌하는 문제에서 정확한 질문을 던진다.',
    appearance: 'Alice, woman knight with long blonde hair, blue eyes, shining gold armor and blue cape' },
  { name: '유지오', importance: 50, persona: '루리드 마을 출신의 키리토 동료. 성실하게 기초부터 확인하고 상대가 이해한 과정을 차분히 되짚는다. 언더월드의 훈련 장면에 등장한다.',
    appearance: 'Eugeo, man with short blond hair, green eyes, tailored blue sword academy uniform' },
  { name: '리즈벳', importance: 40, persona: '시노자키 리카. 대장장이로 실험과 제작을 좋아한다. 도구를 바꿔 가며 잘못된 가설을 눈에 보이게 검증한다.',
    appearance: 'Lisbeth, woman smith with short pink hair, burgundy tunic and leather workshop apron' },
  { name: '실리카', importance: 30, persona: '아야노 케이코. 피나를 돌보는 테이머. 따뜻하고 관찰력이 좋아 모두가 당연하게 여기는 전제를 질문한다.',
    appearance: 'Silica, young dragon tamer with brown twin tails, red and brown adventurer outfit, tiny blue dragon companion' },
  { name: '클라인', importance: 20, persona: '츠보이 료타로. 오래된 길드 동료. 분위기를 풀어 주고 복잡한 규칙을 팀 활동으로 연습시킨다.',
    appearance: 'Klein, adult man with reddish brown hair, red headband and traditional fantasy light armor' },
  { name: '에길', importance: 15, persona: '앤드루 길버트 밀스. 상인과 길드 동료로서 자원과 거래에 익숙하다. 교재 개념을 가게의 재고나 가격 예시로 바꾼다.',
    appearance: 'Agil, tall muscular adult man with brown skin, shaved head, deep green merchant coat' },
  { name: '유이', importance: 10, persona: '아스나와 키리토를 가족으로 여기는 AI 조력자. 자료의 쪽을 안내하고 등장인물이 스스로 내린 결론을 짧게 정리한다.',
    appearance: 'Yui, small friendly AI navigation fairy with long black hair and a simple white dress' },
];

export const COMIC_ART_STYLE = 'Full-bleed animated fantasy film still. One continuous setting from edge to edge, one camera view, clear distinct faces and gestures, clean line art, consistent costumes and proportions. Props and backgrounds have plain, unmarked surfaces.';
