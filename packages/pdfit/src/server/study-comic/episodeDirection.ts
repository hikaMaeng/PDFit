import { MAX_COMIC_PANELS, MIN_COMIC_PANELS, type ComicPanel } from '../../common/protocol/study-comic/index.js';

// A section keeps its dramatic situation on retry; different sections can tell different kinds of stories.
const situations = [
  ['분실물 소동. 소중한 물건을 놓친다. 엉뚱한 곳을 뒤질 이유가 있다. 단서를 하나 기각해야 다음 행동을 정할 수 있다. 물건을 되찾는 순간 인물 사이의 비밀이나 짓궂은 실수가 드러난다.',
    'A lost possession. A plausible false lead costs the owner time. Ruling out one clue allows a new search. Recovering the item reveals a secret or embarrassing mistake.'],
  ['뒤바뀐 부탁. 두 사람이 같은 말을 전혀 다르게 알아듣고 각자 약속을 지키려 한다. 결과가 충돌했을 때 눈앞의 증거를 읽어야 실수를 되돌릴 수 있다.',
    'A crossed promise. Two people hear the same request differently. Both try to keep their word. When the results collide, visible evidence lets one undo the mistake.'],
  ['마감 직전의 오배송. 주인공이 서두르다가 잘못된 선택을 한다. 마감이 다가오는데 아까 웃어넘긴 작은 물건이나 흔적만이 다음 행동의 실마리다.',
    'A delivery against a deadline. A hasty choice sends it awry. As time runs out, a small detail dismissed earlier becomes the clue to the next move.'],
  ['억울한 내기. 상대가 당연히 이긴 줄 아는 순간 뜻밖의 반례가 보인다. 증거를 이용해 판정을 바꾸되, 마지막에 인물이 자기 말 때문에 대가를 치른다.',
    'A disputed wager. A seemingly obvious win has an overlooked counterexample. Evidence changes the ruling, but the winner is caught out by their own words.'],
] as const;

export function episodeDirection(title: string, korean: boolean): string {
  let hash = 0;
  for (const character of title) hash = Math.imul(hash, 31) + character.codePointAt(0)!;
  const situation = situations[(hash >>> 0) % situations.length]!;
  return korean
    ? `편집부의 사건 제안: ${situation[0]} 세계관에 맞게 소품과 사건을 각색한다. 길드 회의, 시뮬레이션, 수업, 노트 정리를 사건으로 삼지 않는다. 주인공 둘이나 셋은 각자 당장 원하는 것이 있다. 상대에게 지금 할 법한 말을 짧게 쓴다. 원문 개념으로 배제할 수 있는 가설과 그 개념만으로는 알아낼 수 없는 사실을 구분한다. 결말에 추가 단서가 필요하면 앞 장면에 보이게 심는다.`
    : `Editor's situation: ${situation[1]} Adapt the props and event to the configured world. A meeting, simulation, class or workbook is not the incident. Give two or three people immediate, different wants and let them speak to those wants. Use the learning objective to rule out a mistaken choice. If the concept alone cannot determine the outcome, plant an observable second clue that can.`;
}

type EpisodeScene = { page: number; action: string; dialogue: ComicPanel['dialogue'] };
type Episode = { scenes: EpisodeScene[]; evidence?: { scene: number; sceneQuote: string }[] };

export function panelBeats(value: unknown) {
  const episode = value as Episode | undefined;
  if (!Array.isArray(episode?.scenes) || episode.scenes.length < 2) return undefined;
  const scenes = episode.scenes;
  const length = Math.min(MAX_COMIC_PANELS, Math.max(MIN_COMIC_PANELS, scenes.length));
  return Array.from({ length }, (_, index) => {
    const start = Math.floor(index * scenes.length / length);
    const end = Math.floor((index + 1) * scenes.length / length);
    const group = scenes.slice(start, Math.max(start + 1, end));
    const lines = end === start ? [] : group.flatMap((scene, offset) => scene.dialogue.map((line) => ({
      line, demonstrates: episode.evidence?.some((entry) => entry.scene === start + offset + 1 && entry.sceneQuote === line.text),
    })));
    // On a crowded beat, preserve the demonstrated concept and the reply that follows it.
    const chosen = lines.length <= 2 ? lines : lines.filter(({ demonstrates }) => demonstrates).slice(0, 2);
    if (lines.length > 2) {
      for (const candidate of [lines.at(-1)!, lines[0]!]) {
        if (chosen.length < 2 && !chosen.includes(candidate)) chosen.push(candidate);
      }
    }
    return { actions: group.map(({ action }) => action), pages: [...new Set(group.map(({ page }) => page))],
      dialogue: lines.filter((entry) => chosen.includes(entry)).map(({ line }) => line) };
  });
}
