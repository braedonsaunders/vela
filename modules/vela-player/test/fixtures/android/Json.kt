package org.json

/** The slice of org.json that production logging uses; Android supplies the real class. */
class JSONObject {
  private val fields = linkedMapOf<String, Any?>()
  fun put(name: String, value: Any?): JSONObject { fields[name] = value; return this }
  override fun toString(): String = fields.entries.joinToString(",", "{", "}") { "\"${it.key}\":${it.value}" }
}
