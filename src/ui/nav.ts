// The screens you can push on top of a tab (detail and form views).
export type View =
  | { kind: 'guns' }
  | { kind: 'gun-detail'; id: string }
  | { kind: 'gun-form'; id?: string }
  | { kind: 'session-form'; id?: string; planned?: boolean; convert?: boolean; date?: string }
  | { kind: 'drills' }
  | { kind: 'drill-form'; id?: string }
  | { kind: 'magazines' }
  | { kind: 'magazine-form'; id?: string }
  | { kind: 'magazine-detail'; id: string }
  | { kind: 'magazine-parts-form'; magId?: string; entryId?: string; part?: string; fromPage?: boolean }
  | { kind: 'references' }
  | { kind: 'reference-detail'; id: string }
  | { kind: 'maintenance' }
  // `fromReminders`: opened from a row in Reminders > Completed, so Save, Delete and Cancel all return there
  // (the same idea as the session form's fromLogList).
  // `fromAllWork`: the same, for a row on a gun's All Work screen.
  | { kind: 'maint-form'; gunId: string; id?: string; fromReminders?: true; fromAllWork?: true }
  // Every work entry for one gun; `id` is the gun.
  | { kind: 'gun-work'; id: string }
  | { kind: 'reminders' }
  | { kind: 'reminder-form'; id?: string; templateKey?: string; firearmId?: string; opticId?: string }
  | { kind: 'malfunctions' }
  | { kind: 'reference-form'; id?: string; copyFrom?: string }
  | { kind: 'match-detail'; id: string }
  | { kind: 'match-form'; id?: string }
  | { kind: 'stage-scores'; id: string }
  | { kind: 'classifier-form'; id?: string }
  | { kind: 'ammo' }
  | { kind: 'ammo-form'; id?: string }
  | { kind: 'costs' }
  | { kind: 'purchase-form'; id?: string }
  // `opticId`: open the screen with that optic's card already expanded (a battery row in
  // Reminders > Completed with no reminder behind it lands here).
  | { kind: 'optics'; opticId?: string }
  | { kind: 'optic-form'; id?: string; firearmId?: string }
  | { kind: 'parts' }
  | { kind: 'part-form'; id?: string }
  | { kind: 'reports'; blocked?: boolean }
  | { kind: 'practiscore-import' }
  | { kind: 'uspsa-import' }
  | { kind: 'help'; tour?: 'quick' | 'full' }
  | { kind: 'numbers'; section?: string }
  | { kind: 'setup' }
  | { kind: 'settings' }
  | { kind: 'sync' }
  | { kind: 'export-csv' }
  | { kind: 'import-csv' }
  | { kind: 'your-data' }
  | { kind: 'drill-history'; name: string }
  // The Steel Challenge tempo trainer. `stage` is an index into SCSA_STAGES
  // (lib/scsaPeaks.ts); absent means the first stage.
  | { kind: 'tempo'; stage?: number }
  | { kind: 'manage-lists' }
  | { kind: 'list-detail'; listId: string };
