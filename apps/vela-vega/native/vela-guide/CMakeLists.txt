find_package(Apmf REQUIRED)
find_package(Kepler REQUIRED)

kepler_add_library(vela-guide SHARED
  engine/GuideEngine.cpp
  kepler/AutoLinkInit.cpp
  kepler/GuideDrawing.cpp
)
target_compile_features(vela-guide PRIVATE cxx_std_17)
target_link_libraries(vela-guide PRIVATE vela-surface-renderer)
set_target_properties(vela-guide PROPERTIES PREFIX "" OUTPUT_NAME "org.vela.vega.guide")
kepler_install_components(vela-guide IN_PROCESS "/org.vela.vega.guide")
