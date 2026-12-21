/** D-25: the pieces /dev/components shows, in order; the test checks each one is on the page. */
export const GALLERY_PIECES = [
  'PageHeader', 'Buttons', 'AsyncButton', 'ConfirmButton', 'Labelled', 'Money', 'MonthNavigator',
  'RowTable', 'EmptyState', 'LoadingState', 'ScreenDataNotice', 'Chart palette',
  'ExpandableSection', 'Selection states', 'InlineEdit', 'Semantic badges',
] as const;

export type GalleryPiece = typeof GALLERY_PIECES[number];
