import mcp_server


def test_mcp_tools_are_explicitly_scoped_to_projects():
    expected = {
        "list_projects",
        "create_project",
        "get_project",
        "search_papers",
        "add_seed",
        "get_graph",
        "expand_graph",
        "list_shares",
        "share_project",
        "remove_share",
        "export_project",
        "get_paper",
    }
    assert expected.issubset(mcp_server.TOOLS)
    assert all(callable(function) for function, _schema in mcp_server.TOOLS.values())


def test_mcp_validates_mutating_arguments_before_network_call(monkeypatch):
    class ShouldNotCall:
        def request(self, *args, **kwargs):  # pragma: no cover - assertion helper
            raise AssertionError("validation should happen before the API request")

    monkeypatch.setattr(mcp_server, "client", ShouldNotCall())
    try:
        mcp_server.create_project("   ")
    except ValueError as error:
        assert "name" in str(error)
    else:  # pragma: no cover - makes the intended contract clear
        raise AssertionError("blank project names must be rejected")

    try:
        mcp_server.export_project("project-1", "xml")
    except ValueError as error:
        assert "json" in str(error)
    else:  # pragma: no cover
        raise AssertionError("unsupported export formats must be rejected")
