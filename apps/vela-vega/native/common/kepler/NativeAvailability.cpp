#include <Kepler/turbomodule/KeplerTurboModule.h>
#include <Kepler/turbomodule/KeplerTurboModuleRegistration.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/IViewManagerFactory.h>
#include <apmf/process.h>

namespace vela::vega {
namespace tm = com::amazon::kepler::turbomodule;
using apmf::iface::com::amazon::kepler::uitoolkit::react::IViewManagerFactory;

class VelaSurfaceAvailability : public tm::KeplerTurboModule {
public:
    VelaSurfaceAvailability() : KeplerTurboModule("VelaSurfaceAvailability") {}

    void aggregateMethods(tm::MethodAggregator<tm::KeplerTurboModule>& methods) const noexcept override {
        methods.addMethod("guideAvailable", 0, &VelaSurfaceAvailability::guideAvailable);
        methods.addMethod("collectionAvailable", 0, &VelaSurfaceAvailability::collectionAvailable);
        methods.addMethod("controlsAvailable", 0, &VelaSurfaceAvailability::controlsAvailable);
    }

    bool guideAvailable() { return available("/org.vela.vega.guide"); }
    bool collectionAvailable() { return available("/org.vela.vega.collection"); }
    bool controlsAvailable() { return available("/org.vela.vega.controls"); }

private:
    static bool available(const char* component) {
        try {
            return bool(apmf::GetProcessObject()->getComponent(component)
                        .TryQueryInterface<IViewManagerFactory>());
        } catch (...) {
            return false;
        }
    }
};
}

extern "C" __attribute__((visibility("default"))) void autoLinkKeplerTurboModulesV1() noexcept {
    using vela::vega::VelaSurfaceAvailability;
    KEPLER_REGISTER_TURBO_MODULE(VelaSurfaceAvailability);
}
