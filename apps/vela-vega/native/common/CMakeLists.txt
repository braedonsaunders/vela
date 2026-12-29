find_package(Apmf REQUIRED)
find_package(Kepler REQUIRED)
find_package(turbomoduleAPI CONFIG REQUIRED)

kepler_add_idl_import_library(vela-surface-idl
  PACKAGES
  com.amazon.kepler.uitoolkit.graphics
  com.amazon.kepler.uitoolkit.react
  com.amazon.kepler.uitoolkit.view
  com.amazon.kepler.input.events
)

add_library(vela-surface-renderer STATIC kepler/SurfaceCanvas.cpp kepler/ArtworkCache.cpp)
set_target_properties(vela-surface-renderer PROPERTIES POSITION_INDEPENDENT_CODE ON)
target_compile_features(vela-surface-renderer PUBLIC cxx_std_17)
target_link_libraries(vela-surface-renderer PUBLIC vela-surface-idl)

kepler_add_turbo_module_library(VelaSurfaceAvailability SHARED kepler/NativeAvailability.cpp)
target_compile_features(VelaSurfaceAvailability PRIVATE cxx_std_17)
target_link_libraries(VelaSurfaceAvailability PRIVATE vela-surface-idl)
install(TARGETS VelaSurfaceAvailability)
