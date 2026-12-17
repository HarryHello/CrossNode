import { createContext } from 'react';

export type DraftFiles = {
  files: File[];
  add: (files: File[]) => void;
  remove: (files: File[]) => void;
};
export const AttachmentDraft = createContext<DraftFiles>({
  files: [], add() {}, remove() {},
});
