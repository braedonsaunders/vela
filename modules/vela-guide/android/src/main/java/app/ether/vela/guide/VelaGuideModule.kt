package app.ether.vela.guide

import android.content.Context
import android.graphics.drawable.Drawable
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.sharedobjects.SharedRef
import expo.modules.kotlin.modules.ModuleDefinition

class VelaGuideModule : Module() {
  private val openingLineups get() = appContext.reactContext?.getSharedPreferences("guide_opening", Context.MODE_PRIVATE)

  override fun definition() = ModuleDefinition {
    Name("VelaGuide")

    Function("readScopedOpeningLineup") { scope: String ->
      openingLineups?.getString("viewer.$scope", null)
    }
    Function("clearScopedOpeningLineup") { scope: String ->
      openingLineups?.let { storage ->
        val recent = storage.getString("recent", null)?.split('\n').orEmpty().filter { it != scope }
        storage.edit().remove("viewer.$scope").putString("recent", recent.joinToString("\n")).apply()
      }
    }
    Function("writeScopedOpeningLineup") { scope: String, value: String ->
      if (scope.length <= 512 && value.toByteArray().size <= 64 * 1024) openingLineups?.let { storage ->
        val recent = storage.getString("recent", null)?.split('\n').orEmpty().filter { it != scope } + scope
        val edit = storage.edit().putString("viewer.$scope", value)
        for (expired in recent.dropLast(4)) edit.remove("viewer.$expired")
        edit.putString("recent", recent.takeLast(4).joinToString("\n")).apply()
      }
    }

    View(VelaGuideView::class) {
      Events("onWindow", "onProgramme", "onExit", "onDataApplied")
      Prop("lineup") { view: VelaGuideView, json: String -> view.setLineup(json) }
      AsyncFunction("deliverData") { view: VelaGuideView, json: String -> view.setData(json) }
      Prop("command") { view: VelaGuideView, command: Map<String, Any?> -> view.navigate(command) }
      Prop("panelOpen") { view: VelaGuideView, value: Boolean -> view.setPanelOpen(value) }
      Prop("holdBack") { view: VelaGuideView, value: Boolean -> view.holdBack = value }
      Prop("holdBackOutside") { view: VelaGuideView, value: Boolean -> view.holdBackOutside = value }
      Prop("active") { view: VelaGuideView, active: Boolean -> view.setActive(active) }
      Prop("diagnostics") { view: VelaGuideView, enabled: Boolean -> view.diagnostics = enabled }
    }

    View(VelaGuideTouchView::class) {
      Events("onWindow", "onProgramme", "onFoldProgress", "onDataApplied")
      Prop("lineup") { view: VelaGuideTouchView, json: String -> view.setLineup(json) }
      Prop("data") { view: VelaGuideTouchView, json: String -> view.setData(json) }
      AsyncFunction("deliverData") { view: VelaGuideTouchView, json: String -> view.setData(json) }
      Prop("command") { view: VelaGuideTouchView, command: Map<String, Any?> -> view.navigate(command) }
      Prop("groups") { view: VelaGuideTouchView, json: String -> view.setGroups(json) }
      Prop("selection") { view: VelaGuideTouchView, selection: Map<String, String> -> view.setSelection(selection) }
      Prop("active") { view: VelaGuideTouchView, active: Boolean -> view.setActive(active) }
      Prop("diagnostics") { view: VelaGuideTouchView, enabled: Boolean -> view.diagnostics = enabled }
    }

    View(VelaPagePaintView::class) {
      Prop("paint") { view: VelaPagePaintView, paint: String -> view.setPaint(paint) }
      Prop("image") { view: VelaPagePaintView, image: SharedRef<Drawable>? -> view.artwork = image?.ref }
      OnViewDidUpdateProps { view: VelaPagePaintView -> view.refresh() }
    }

    View(GuideTouchGroupStrip::class) {
      Events("onPick")
      Prop("tabs") { view: GuideTouchGroupStrip, json: String -> view.setTabs(json) }
      Prop("selected") { view: GuideTouchGroupStrip, id: String -> view.setSelected(id) }
    }

  }
}
