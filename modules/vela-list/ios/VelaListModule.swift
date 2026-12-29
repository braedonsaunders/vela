import ExpoModulesCore

public final class VelaListModule: Module {
    public func definition() -> ModuleDefinition {
        Name("VelaList")
        View(VelaListView.self) {
            Events("onPick", "onRowFocus", "onRowMenu", "onRowAction", "onClose", "onWindow", "onSide")
            Prop("data") { (view: VelaListView, json: String) in view.receive(json) }
            Prop("updates") { (view: VelaListView, json: String) in view.receivePatch(json) }
            Prop("palette") { (view: VelaListView, json: String) in view.setPalette(json) }
            Prop("initialFocus") { (view: VelaListView, value: String) in view.initialFocus = value }
            Prop("selected") { (view: VelaListView, value: String) in view.selected = value }
            Prop("autoFocus") { (view: VelaListView, value: Bool) in view.autoFocus = value }
            Prop("columns") { (view: VelaListView, value: Int) in view.columns = max(1, value) }
            Prop("trap") { (view: VelaListView, value: Bool) in view.trap = value }
            Prop("active") { (view: VelaListView, value: Bool) in view.active = value }
            Prop("still") { (view: VelaListView, value: Bool) in view.still = value }
            Prop("rtl") { (view: VelaListView, value: Bool) in view.rtl = value }
            Prop("fontScale") { (view: VelaListView, value: Double) in view.fontScale = value }
            Prop("bottomPadding") { (view: VelaListView, value: Double) in view.bottomPadding = value }
            Prop("statusBarTop") { (view: VelaListView, value: Bool) in view.statusBarTop = value }
            Prop("toTop") { (view: VelaListView, value: Int) in view.toTop(value) }
            Prop("diagnostics") { (view: VelaListView, value: Bool) in view.diagnostics = value }
            Prop("observeFocus") { (view: VelaListView, value: Bool) in view.observeFocus = value }
            Prop("observeWindow") { (view: VelaListView, value: Bool) in view.observeWindow = value }
            Prop("sideKeys") { (view: VelaListView, value: Bool) in view.sideKeys = value }
            Prop("immediateFocus") { (view: VelaListView, value: Bool) in view.immediateFocus = value }
            Prop("dismissible") { (view: VelaListView, value: Bool) in view.dismissible = value }
            Prop("hasRowMenu") { (view: VelaListView, value: Bool) in view.hasRowMenu = value }
            OnViewDidUpdateProps { (view: VelaListView) in view.applyProps() }
        }
    }
}
