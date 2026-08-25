import { afterEach, describe, expect, it } from "bun:test";
import { cleanup, render, screen } from "@testing-library/react";
import SearchSortBar from "../SearchSortBar.tsx";

/**
 * Component tests for the PLP search chrome (count + mobile filter toggle).
 * Sort is exercised without options so no router context is required.
 */

describe("SearchSortBar", () => {
  afterEach(cleanup);

  it("renders the results count in English", () => {
    render(
      <SearchSortBar recordPerPage={12} totalRecords={48} sortOptions={[]} url="/s?q=shoes" />,
    );
    expect(screen.getByText("12 of 48 results")).toBeTruthy();
  });

  it("caps the count at the total (no '12 of 1 result' overflow)", () => {
    render(<SearchSortBar recordPerPage={12} totalRecords={1} sortOptions={[]} url="/s?q=shoes" />);
    expect(screen.getByText("1 of 1 result")).toBeTruthy();
    expect(screen.queryByText(/12 of 1/)).toBeNull();
  });

  it("renders the zero-results string in English", () => {
    render(<SearchSortBar recordPerPage={12} totalRecords={0} sortOptions={[]} url="/s?q=shoes" />);
    expect(screen.getByText("0 results")).toBeTruthy();
  });

  it("labels the mobile filter toggle in English", () => {
    render(
      <SearchSortBar
        recordPerPage={12}
        totalRecords={48}
        sortOptions={[]}
        url="/s?q=shoes"
        filterDrawerId="filter-drawer"
      />,
    );
    expect(screen.getByText("Filters")).toBeTruthy();
  });
});
