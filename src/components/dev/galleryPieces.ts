/** D-25: the pieces /dev/components shows, in order; the test checks each one is on the page. */
export const GALLERY_PIECES = [
  'PageHeader', 'Buttons', 'AsyncButton', 'ConfirmButton', 'Labelled', 'Money', 'MonthNavigator',
  'RowTable', 'EmptyState', 'LoadingState', 'ScreenDataNotice', 'Chart palette',
  'ExpandableSection', 'Selection states', 'InlineEdit', 'Semantic badges',
  'Financial states', 'Tabs and segmented', 'Choices', 'Form fields', 'Table actions', 'Uploads and drag controls',
] as const;

export type GalleryPiece = typeof GALLERY_PIECES[number];
