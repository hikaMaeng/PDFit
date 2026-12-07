import { readFile } from 'node:fs/promises';
import path from 'node:path';

type Pose = { id: string; title: string; prompt: string; angle: string };
let catalog: Promise<Pose[]> | undefined;

export function comicPoses(): Promise<Pose[]> {
  // The standalone Docker image verifies and installs this catalog. Other hosts can omit it.
  catalog ??= readFile(path.resolve('/app/study-poses/catalog.json'), 'utf8').then((raw: string) => {
    const items: unknown = JSON.parse(raw).items;
    return Array.isArray(items) ? items.filter((item): item is Pose =>
      item && ['id', 'title', 'angle', 'prompt'].every(key => typeof item[key] === 'string')) : [];
  }).catch(() => []);
  return catalog;
}

export function poseChoices(poses: Pose[]) {
  // All five views share the base ID. Only list each action once in the model's context.
  return poses.filter(pose => pose.angle === 'front').map(pose => ({
    action: pose.title, base: pose.id.replace(/_front$/, ''),
  }));
}


export const POSE_PLANNING_INSTRUCTIONS = `For each character, distinguish the actions, camera and contacts required by the scene from optional expressions or gestures. Choose visible body cues: supporting hand or leg, shoulder and torso direction, head tilt, gaze, and the hand that touches a prop. Compare plausible alternatives for ambiguous gestures. Make the principal action readable at the requested camera angle. Keep the positions of the two characters and their shared point of contact consistent with adjacent panels. If a pose catalog shortlist is supplied, consider title, body and angle descriptions, situations and conflicting evidence. Inspect the candidate images when supplied; compare the principal action, visible cues and what would need to change. Leave a pose unmatched when it would require changing the principal action. Never claim to see an occluded detail or to have seen an image that was not supplied.`;
