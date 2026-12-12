// The compiled interactive parts documents place by name (`{ type: 'widget', widget: <name> }`).
// One line per widget; each lives in its own file or directory under widgets/. A name not listed
// draws nothing.
import type { ComponentType } from 'react';
import type { WidgetProps } from '../host';
import { DiscSceneWidget } from './disc';
import { GuideWidget, LiveTileWidget } from './guide';
import { PlayerChrome } from './player/chrome';
import { SearchInput } from './search-input';
import { ServerSwitcher } from './auth/server-switcher';
import { TextInput } from './auth/text-input';
import { HeroArtwork } from './common/hero-artwork';
import { CardPreview, HeroPreview } from './common/preview';
import { Select } from './common/select';
import { Sentinel } from './common/sentinel';
import { LibraryTabs, LibraryFacets, LibraryToolbar } from './library/presentation';
import { LibraryLetters } from './library/letters';
import { LibrarySmartView } from './library/smart-view';
import { YearInput } from './library/year-input';

import { RowLink } from './row-link';
import { LoadingWidget } from './common/loading';
import { HomeSlowWidget } from './common/home-slow';
import { TitleActions } from './title-actions';
import { MediaPageWidget } from './media/page-widget';

export const WIDGETS: Record<string, ComponentType<WidgetProps>> = {
  rowLink: RowLink,
  contentLoader: LoadingWidget,
  homeSlow: HomeSlowWidget,
  titleActions: TitleActions,
  mediaPage: MediaPageWidget,
  searchInput: SearchInput,
  textInput: TextInput,
  serverSwitcher: ServerSwitcher,
  select: Select,
  sentinel: Sentinel,
  cardPreview: CardPreview,
  heroPreview: HeroPreview,
  heroArtwork: HeroArtwork,
  playerChrome: PlayerChrome,
  discScene: DiscSceneWidget,
  guide: GuideWidget,
  liveTile: LiveTileWidget,
  yearInput: YearInput,
  libraryToolbar: LibraryToolbar,
  libraryLetters: LibraryLetters,
  libraryTabs: LibraryTabs,
  libraryFacets: LibraryFacets,
  librarySmartView: LibrarySmartView,
};

/** The widgets that take focus themselves. The rest (sentinel, previews, the live tile) only draw,
 * so a TV focus guide around nothing but them would be an empty destination (render.tsx). */
export const FOCUSABLE_WIDGETS = new Set([
  'rowLink',
  'searchInput',
  'textInput',
  'serverSwitcher',
  'select',
  'playerChrome',
  'discScene',
  'guide',
  'yearInput',
  'libraryToolbar',
  'libraryLetters',
  'libraryTabs',
  'libraryFacets',
  'librarySmartView',
  'homeSlow',
  'titleActions',
  'mediaPage',
]);
