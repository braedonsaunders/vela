find_package(Apmf REQUIRED)
find_package(Kepler REQUIRED)

kepler_add_library(vela-collection SHARED
  engine/CollectionEngine.cpp
  kepler/AutoLinkInit.cpp
  kepler/CollectionDrawing.cpp
  kepler/HomeScroll.cpp
)
target_compile_features(vela-collection PRIVATE cxx_std_17)
target_link_libraries(vela-collection PRIVATE vela-surface-renderer)
set_target_properties(vela-collection PROPERTIES PREFIX "" OUTPUT_NAME "org.vela.vega.collection")
kepler_install_components(vela-collection IN_PROCESS "/org.vela.vega.collection")
