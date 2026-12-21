export const HAND_GESTURES = ['Pointing_Up', 'Victory', 'Closed_Fist', 'Open_Palm', 'Thumb_Up', 'Thumb_Down', 'ILoveYou'] as const;
export type HandGesture = typeof HAND_GESTURES[number];

export function isHandGesture(value: string | undefined): value is HandGesture {
  return HAND_GESTURES.some((gesture) => gesture === value);
}
