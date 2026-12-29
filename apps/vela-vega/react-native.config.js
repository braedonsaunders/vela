module.exports = {
  dependency: {
    platforms: {
      kepler: {
        autolink: {
          VelaSurfaceAvailability: {
            libraryName: 'libVelaSurfaceAvailability.so',
            linkDynamic: false,
            provider: 'application',
            components: [],
            turbomodules: ['VelaSurfaceAvailability'],
          },
          VelaCollection: {
            uiComponentName: '/org.vela.vega.collection',
            linkDynamic: true,
            provider: 'application',
            components: ['VelaCollection', 'VelaList', 'VelaHomeScroll'],
            turbomodules: [],
          },
          VelaControls: {
            uiComponentName: '/org.vela.vega.controls',
            linkDynamic: true,
            provider: 'application',
            components: ['VelaTimeline', 'VelaControlButton', 'VelaControlVolume', 'VelaControlsLayer'],
            turbomodules: [],
          },
          VelaGuide: {
            uiComponentName: '/org.vela.vega.guide',
            linkDynamic: true,
            provider: 'application',
            components: ['VelaGuide'],
            turbomodules: [],
          },
        },
      },
    },
  },
};
