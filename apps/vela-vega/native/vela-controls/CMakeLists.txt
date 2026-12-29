find_package(Apmf REQUIRED)
find_package(Kepler REQUIRED)

kepler_add_library(vela-controls SHARED
  engine/ControlsEngine.cpp
  kepler/AutoLinkInit.cpp
)
target_compile_features(vela-controls PRIVATE cxx_std_17)
target_link_libraries(vela-controls PRIVATE vela-surface-renderer)
set_target_properties(vela-controls PROPERTIES PREFIX "" OUTPUT_NAME "org.vela.vega.controls")
kepler_install_components(vela-controls IN_PROCESS "/org.vela.vega.controls")
