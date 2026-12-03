import QtQuick
import QtQuick.Controls
import SamplerMCP

import Panels
import Spectrum.Controls

PanelBase {
	id: root

	SamplerMCP {
		id: api
	}
	PanelContent {
		Column {
			width: parent.width
			spacing: 12

			Label {
				id: statusLabel
				width: parent.width
				wrapMode: Text.Wrap
				text: "Sampler MCP: " + api.status()
			}
			Button {
				text: "Refresh"
				size: Button.Size.Small
				onClicked: statusLabel.text = "Sampler MCP: " + api.status()
			}
			Button {
				id: executeButton
				text: "Allow raw Python: " + (api.allowExecute() ? "on" : "off")
				size: Button.Size.Small
				onClicked: executeButton.text = "Allow raw Python: " + (api.toggleExecute() ? "on" : "off")
			}
		}
	}
}
